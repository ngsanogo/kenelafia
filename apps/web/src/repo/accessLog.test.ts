import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import type { KeyProvider } from './keyProvider'
import { installTelemetry, uninstallTelemetry } from '@/telemetry/install'
import { listTelemetry, resetTelemetryEpochCache } from '@/telemetry/store'
import {
  BreakGlassReasonRequiredError,
  logAccess,
  logAccessBestEffort,
  recordBreakGlass,
  listAccessLog,
  listUserPolicyHistory,
  matchesAccessLogFilter,
  type AccessActor,
} from './accessLog'

/**
 * Polls until `predicate` holds, instead of a fixed `setTimeout`: the writes under test are
 * fire-and-forget, so a fixed wait would race them and could make a negative assertion pass for
 * the wrong reason.
 */
async function waitFor(predicate: () => Promise<boolean>, what = 'condition'): Promise<void> {
  const deadline = Date.now() + 2_000
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

async function waitForTelemetry(database: KenelafiaDB, code: string): Promise<{ errorName?: string }> {
  let row: { errorName?: string } | undefined
  await waitFor(async () => {
    row = (await listTelemetry(database)).find((r) => r.code === code)
    return row !== undefined
  }, `telemetry ${code}`)
  return row ?? {}
}

let dbCounter = 0
let db: KenelafiaDB
let dbName: string
/** A workstation with no encryption key: entries stay readable for these tests. */
const noKey: KeyProvider = { getDek: () => undefined }
const actor: AccessActor = {
  siteId: 'site-1',
  deviceId: 'dev-1',
  userId: 'u-1',
  userName: 'Dr Awa',
  role: 'Physician',
}

beforeEach(() => {
  resetTelemetryEpochCache()
  dbName = `test-accesslog-${dbCounter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('access log', () => {
  it('records a read access and reads it back newest to oldest', async () => {
    await logAccess(
      db,
      { actor, action: 'view-record', targetType: 'Patient', targetId: 'p-1' },
      noKey,
      '2026-07-05T10:00:00.000Z',
    )
    await logAccess(db, { actor, action: 'search' }, noKey, '2026-07-05T10:01:00.000Z')
    const rows = await listAccessLog(db)
    expect(rows).toHaveLength(2)
    expect(rows[0].action).toBe('search') // newest first
    expect(rows[1].action).toBe('view-record')
    expect(rows[1].targetId).toBe('p-1')
    expect(rows[1].userName).toBe('Dr Awa')
  })

  it('a normal access is not flagged as an emergency', async () => {
    await logAccess(db, { actor, action: 'view-record', targetId: 'p-2' }, noKey)
    const [row] = await listAccessLog(db)
    expect(row.emergency).toBeUndefined()
  })

  it('break-glass is traced, as an emergency, with a justification', async () => {
    await recordBreakGlass(
      db,
      {
        actor,
        targetType: 'Patient',
        targetId: 'p-9',
        reason: 'Urgence obstétricale — dossier requis immédiatement',
      },
      noKey,
    )
    const emergencies = (await listAccessLog(db)).filter((e) => matchesAccessLogFilter(e, 'emergency'))
    expect(emergencies).toHaveLength(1)
    expect(emergencies[0].action).toBe('break-glass')
    expect(emergencies[0].emergency).toBe(true)
    expect(emergencies[0].reason).toContain('Urgence')
  })

  it('refuses a break-glass with an empty justification (fail-closed)', async () => {
    for (const reason of ['', '   ', '\n\t']) {
      await expect(recordBreakGlass(db, { actor, targetId: 'p-3', reason }, noKey)).rejects.toThrow(
        BreakGlassReasonRequiredError,
      )
    }
    // The refused overrides left no trace: an untraceable emergency access is never recorded.
    expect((await listAccessLog(db)).filter((e) => e.emergency)).toHaveLength(0)
  })
})

describe('matchesAccessLogFilter', () => {
  it('isolates policy-change and emergency rows', async () => {
    await logAccess(db, { actor, action: 'view-record', targetId: 'p-1' }, noKey)
    await logAccess(db, { actor, action: 'policy-change', targetId: 'u-1' }, noKey)
    await recordBreakGlass(db, { actor, targetId: 'p-2', reason: 'urgence' }, noKey)
    const rows = await listAccessLog(db)
    expect(rows.filter((r) => matchesAccessLogFilter(r, 'policy'))).toHaveLength(1)
    expect(rows.filter((r) => matchesAccessLogFilter(r, 'emergency'))).toHaveLength(1)
    expect(rows.filter((r) => matchesAccessLogFilter(r, 'access'))).toHaveLength(1)
    expect(rows.filter((r) => matchesAccessLogFilter(r, 'all'))).toHaveLength(3)
  })
})

describe('listUserPolicyHistory', () => {
  it('returns policy-change rows for the target user only, newest first', async () => {
    await logAccess(db, { actor, action: 'policy-change', targetId: 'u-a', reason: 'A1' }, noKey)
    await logAccess(db, { actor, action: 'policy-change', targetId: 'u-b', reason: 'B1' }, noKey)
    await logAccess(db, { actor, action: 'policy-change', targetId: 'u-a', reason: 'A2' }, noKey)
    await logAccess(db, { actor, action: 'view-record', targetId: 'u-a' }, noKey)
    const rows = await listUserPolicyHistory(db, 'u-a')
    expect(rows).toHaveLength(2)
    expect(rows[0].reason).toBe('A2')
    expect(rows[1].reason).toBe('A1')
  })
})

/**
 * A best-effort audit write is allowed to FAIL. It is not allowed to fail INVISIBLY: a journal
 * that drops entries in silence cannot answer "who consulted which record, and when" — the one
 * question this journal exists to answer.
 */
describe('access log — best-effort writes are absorbed, never erased', () => {
  it('does not reject the caller when the journal write fails, and counts the loss', async () => {
    await installTelemetry(db)
    try {
      vi.spyOn(db.accessLog, 'add').mockRejectedValue(new DOMException('disk', 'QuotaExceededError'))

      // Asserting `resolves`, not merely "did not throw": callers await this on service paths,
      // so a rejected promise would abort a completed operation.
      await expect(
        logAccessBestEffort(db, { actor, action: 'view-record', targetType: 'Patient' }, noKey),
      ).resolves.toBeUndefined()

      const counters = await waitForTelemetry(db, 'audit.write_failed')
      expect(counters.errorName).toBe('QuotaExceededError')
      // And the journal really is empty — otherwise this test would prove nothing about the loss.
      vi.restoreAllMocks()
      expect(await listAccessLog(db)).toHaveLength(0)
    } finally {
      vi.restoreAllMocks()
      uninstallTelemetry()
    }
  })

  it('counts nothing when the write succeeds', async () => {
    await installTelemetry(db)
    try {
      void logAccessBestEffort(db, { actor, action: 'view-record', targetType: 'Patient' }, noKey)
      // Wait for success first — otherwise "no failure counted" could just mean "not finished yet".
      await waitFor(async () => (await listAccessLog(db)).length === 1)

      const failures = (await listTelemetry(db)).filter((r) => r.code === 'audit.write_failed')
      expect(failures).toEqual([])
    } finally {
      uninstallTelemetry()
    }
  })
})
