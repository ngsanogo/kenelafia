import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { generateDek, importDek } from '@/core/keyvault'
import { SessionKeyProvider } from './keyProvider'
import {
  awaitPendingChangeLogSeals,
  hydrateAccessLogEntry,
  openChangeLogPatch,
  persistSealedChangeLogPatch,
  sealChangeLogPatch,
  trackChangeLogSeal,
} from './auditSeal'
import { logAccess, listAccessLog } from './accessLog'
import type { ChangeLogEntry } from '@kenelafia/domain/changelog'

let dbCounter = 0
let db: KenelafiaDB
let dbName: string
let dek: CryptoKey

beforeEach(async () => {
  dbName = `test-audit-seal-${dbCounter++}`
  db = openDb(dbName)
  const bytes = generateDek()
  dek = await importDek(bytes)
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('auditSeal — changeLog patch', () => {
  it('seals and opens a patch round-trip', async () => {
    const changeId = 'chg-1'
    const patch = { family: 'Traoré', given: ['Awa'] }
    const encPatch = await sealChangeLogPatch(dek, changeId, patch)
    const entry: ChangeLogEntry = {
      changeId,
      entityType: 'Patient',
      entityId: 'p-1',
      category: 'demographic',
      op: 'create',
      version: 1,
      baseVersion: null,
      hlc: '1:0:dev',
      deviceId: 'd-1',
      siteId: 's-1',
      authorId: '00000000-0000-4000-8000-000000000001',
      wallClock: '2026-07-15T10:00:00.000Z',
      changedFields: ['family'],
      encPatch,
      syncState: 'pending',
      attemptCount: 0,
    }
    const opened = await openChangeLogPatch(dek, entry)
    expect(opened).toEqual(patch)
  })

  it('persists encPatch and clears cleartext via migration helper', async () => {
    const seq = await db.changeLog.add({
      changeId: 'chg-2',
      entityType: 'Patient',
      entityId: 'p-2',
      category: 'demographic',
      op: 'update',
      version: 2,
      baseVersion: 1,
      hlc: '2:0:dev',
      deviceId: 'd-1',
      siteId: 's-1',
      authorId: '00000000-0000-4000-8000-000000000002',
      wallClock: '2026-07-15T10:01:00.000Z',
      changedFields: ['phone'],
      patch: { phone: '+223 00 70 00 00' },
      syncState: 'pending',
      attemptCount: 0,
    })
    await persistSealedChangeLogPatch(db, seq, 'chg-2', { phone: '+223 00 70 00 00' }, dek)
    const stored = await db.changeLog.get(seq)
    expect(stored?.encPatch).toBeDefined()
    expect(stored?.patch).toBeUndefined()
    const opened = await openChangeLogPatch(dek, stored!)
    expect(opened.phone).toBe('+223 00 70 00 00')
  })
})

describe('auditSeal — accessLog labels', () => {
  it('seals userName and reason at rest when DEK is available', async () => {
    const kp = new SessionKeyProvider()
    kp.setDek(dek)
    await logAccess(
      db,
      {
        actor: {
          siteId: 's-1',
          deviceId: 'd-1',
          userId: 'u-1',
          userName: 'Dr Awa',
          role: 'Physician',
        },
        action: 'break-glass',
        targetType: 'Patient',
        targetId: 'p-9',
        targetLabel: 'Fatou Koné',
        reason: 'Urgence obstétricale',
        emergency: true,
      },
      kp,
      '2026-07-15T12:00:00.000Z',
    )
    const raw = await db.accessLog.toArray()
    expect(raw[0].enc).toBeDefined()
    expect(raw[0].userName).toBeUndefined()
    expect(raw[0].reason).toBeUndefined()

    const rows = await listAccessLog(db, 10, kp)
    expect(rows[0].userName).toBe('Dr Awa')
    expect(rows[0].reason).toContain('Urgence')
    expect(rows[0].targetLabel).toBe('Fatou Koné')
  })

  it('hides sealed labels when session is locked', async () => {
    const kp = new SessionKeyProvider()
    kp.setDek(dek)
    await logAccess(
      db,
      {
        actor: { siteId: 's-1', deviceId: 'd-1', userId: 'u-1', userName: 'Secret' },
        action: 'search',
      },
      kp,
    )
    kp.clear()
    const raw = await db.accessLog.toArray()
    const hydrated = await hydrateAccessLogEntry(undefined, raw[0])
    expect(hydrated.userName).toBeUndefined()
  })
})

describe('in-flight changeLog seals are tracked, not fired and forgotten', () => {
  /**
   * A post-transaction seal that fires and forgets, with its rejection swallowed, leaves two
   * problems: a failed seal leaves a cleartext patch on disk silently, and nothing can observe
   * completion — a bench asserting "no cleartext patch left" could race seals still in flight.
   * These tests pin the two properties that avoid both.
   */
  // Each case tracks seals for its own database object: the tracker keeps its counters per object,
  // for the life of the module, so a shared one carried one case's failure into the next.

  it('waits for a seal that is still running', async () => {
    const db = { name: 'database with a pending seal' }
    let resolveSeal!: () => void
    let sealDone = false
    trackChangeLogSeal(
      db,
      new Promise<void>((res) => (resolveSeal = res)).then(() => {
        sealDone = true
      }),
    )

    // Not awaited yet: the seal is genuinely still pending, which is the racy window.
    expect(sealDone).toBe(false)

    const waiter = awaitPendingChangeLogSeals(db)
    resolveSeal()
    const state = await waiter

    expect(sealDone).toBe(true)
    expect(state.failures).toBe(0)
  })

  it('COUNTS a seal that fails instead of discarding it', async () => {
    const db = { name: 'database with a failing seal' }
    const boom = new Error('vault unavailable')
    trackChangeLogSeal(db, Promise.reject(boom))

    const state = await awaitPendingChangeLogSeals(db)
    expect(state.failures).toBe(1)
    expect(state.lastError).toBe(boom)
  })

  it('also waits for a seal started WHILE we were waiting', async () => {
    // The loop in awaitPendingChangeLogSeals exists for this: returning after a single pass would
    // leave a newly started seal in flight and re-open the race it closes.
    const other = { name: 'fake-db-late-seal' }
    let secondDone = false
    let releaseFirst!: () => void
    const first = new Promise<void>((res) => (releaseFirst = res))

    trackChangeLogSeal(
      other,
      first.then(() => {
        trackChangeLogSeal(
          other,
          Promise.resolve().then(() => {
            secondDone = true
          }),
        )
      }),
    )

    const waiter = awaitPendingChangeLogSeals(other)
    releaseFirst()
    await waiter
    expect(secondDone).toBe(true)
  })
})
