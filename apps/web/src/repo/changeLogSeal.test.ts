import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { resealJournals } from './resealJournals'
import { ReadGuard } from '@/auth/readGuard'
import type { WriteContext } from './repository'
import { awaitPendingChangeLogSeals, openChangeLogPatch } from './auditSeal'
import { installTelemetry, uninstallTelemetry } from '@/telemetry/install'
import { listTelemetry } from '@/telemetry/store'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'

/**
 * Seals the change-log patch outside the write transaction, unawaited (`sealChangeLogAfterWrite`):
 * Web Crypto is async, and awaiting it inside a Dexie `rw` auto-commits and breaks atomicity. This
 * leaves a brief window where the committed patch sits in the clear until a microtask swaps it for
 * `encPatch`; `resealJournals` catches anything a power cut leaves exposed. These tests pin that
 * shape against the obvious "fixes": awaiting the seal (breaks atomicity) or dropping the boot
 * sweep (leaves PHI exposed for good).
 */

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
let counter = 0
const ctx: WriteContext = { siteId: 's', deviceId: 'd', userId: 'u', role: 'ItAdmin' }

beforeEach(async () => {
  dbName = `test-cl-seal-${counter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

/** Settles the fire-and-forget seal without leaning on a fixed delay. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

describe('change-log patch: sealed after the write, never left in the clear', () => {
  it('the entity is sealed INSIDE the write — no window at all there', async () => {
    const rec = await repos.debugRecords.create({ label: 'l', payload: 'SECRET-PAYLOAD' }, ctx)
    const row = await db.debugRecords.get(rec.id)
    expect(row?.enc).toBeDefined()
    expect(row?.payload, 'the entity never touches disk in the clear').toBeUndefined()
  })

  it('the journal patch ends up sealed, cleartext dropped', async () => {
    await repos.debugRecords.create({ label: 'l', payload: 'SECRET-PAYLOAD' }, ctx)
    await settle()
    const entry = (await db.changeLog.orderBy('seq').toArray())[0]
    expect(entry.encPatch, 'patch must be sealed').toBeDefined()
    expect(entry.patch, 'cleartext patch must be gone').toBeUndefined()
    expect(JSON.stringify(entry), 'no payload survives anywhere on the row').not.toContain(
      'SECRET-PAYLOAD',
    )
  })

  it('a sealed create never parks nominative PHI in the cleartext journal window', async () => {
    // Hold the post-tx seal's disk write so the committed cleartext patch stays observable.
    // `changeLog.add` (inside the create tx) is untouched; only the seal's `.update` hangs.
    vi.spyOn(db.changeLog, 'update').mockImplementation(
      () => new Promise(() => {}) as ReturnType<typeof db.changeLog.update>,
    )

    await db.singletons.put({
      key: SINGLETON.site,
      siteId: ctx.siteId,
      codePrefix: 'CSK',
      name: 'Test',
      createdAt: '2026-01-01T00:00:00.000Z',
      enrolledBy: ctx.userId,
    } satisfies SiteSingleton)

    await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        sex: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      } as never,
      ctx,
    )

    const entry = (await db.changeLog.orderBy('seq').toArray())[0]
    expect(entry.patch, 'seal held — cleartext row still present').toBeDefined()
    expect(entry.patch?.family, 'nominative field must not sit in clear on disk').toBeUndefined()
    expect(entry.patch?.given).toBeUndefined()
    expect(
      JSON.stringify(entry.patch),
      'family must not appear anywhere in the disk patch',
    ).not.toContain('Traoré')
    expect(entry.patch?.enc, 'entity envelope must be on the disk-safe patch').toBeDefined()
    expect(entry.patch?.readableId).toMatch(/^CSK-/)

    vi.restoreAllMocks()
  })

  it('after seal, the opened create patch still carries the full payload', async () => {
    await db.singletons.put({
      key: SINGLETON.site,
      siteId: ctx.siteId,
      codePrefix: 'CSK',
      name: 'Test',
      createdAt: '2026-01-01T00:00:00.000Z',
      enrolledBy: ctx.userId,
    } satisfies SiteSingleton)
    await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        sex: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      } as never,
      ctx,
    )
    await settle()
    await awaitPendingChangeLogSeals(db)
    const entry = (await db.changeLog.orderBy('seq').toArray())[0]
    const patch = await openChangeLogPatch(kp.getDek(), entry)
    expect(patch.family).toBe('Traoré')
    expect(patch.given).toEqual(['Awa'])
    expect(patch.enc).toBeDefined()
  })

  it('a patch left in the clear by a power cut is re-sealed at the next unlock', async () => {
    // Exactly what a cut between commit and seal leaves behind: a committed row, patch in the clear.
    await db.changeLog.add({
      changeId: 'c-orphan',
      entityType: 'DebugRecord',
      entityId: 'e-orphan',
      category: 'system',
      op: 'create',
      version: 1,
      baseVersion: null,
      hlc: '000000001700000:00001:d',
      deviceId: 'd',
      siteId: 's',
      authorId: 'u',
      wallClock: '2026-07-17T00:00:00.000Z',
      changedFields: ['payload'],
      patch: { payload: 'SECRET-PAYLOAD' },
      syncState: 'pending',
      attemptCount: 0,
    })

    await resealJournals(db, kp, openGuard())

    const healed = (await db.changeLog.where('changeId').equals('c-orphan').toArray())[0]
    expect(healed.encPatch, 'the boot sweep must seal it').toBeDefined()
    expect(healed.patch, 'and drop the cleartext').toBeUndefined()
  })
})

/** Bare Dexie: no middleware installed, so there is nothing to authorize. */
function openGuard(): ReadGuard {
  const g = new ReadGuard()
  g.set({ kind: 'open', reason: 'unit test on a bare Dexie: no read guard is installed' })
  return g
}

/**
 * The window is acceptable because the boot sweep re-seals it; a seal that fails silently is not —
 * encryption at rest is fail-closed. The write has already committed, so a failed seal cannot
 * throw; it must be counted instead, exactly like the access journal does.
 */
describe('a change-log seal that fails is counted, never swallowed', () => {
  it('reports audit.seal_failed and leaves the write intact', async () => {
    const db2 = openDb(`test-seal-fail-${Date.now()}`)
    try {
      await installTelemetry(db2)
      const kp2 = new SessionKeyProvider()
      kp2.setDek(await importDek(generateDek()))
      const repos2 = makeRepositories(db2, kp2)

      // The seal runs after the transaction; make that step fail the way a full disk would.
      vi.spyOn(db2.changeLog, 'update').mockRejectedValue(new DOMException('disk', 'QuotaExceededError'))

      // The write must still succeed — the transaction already committed before sealing starts.
      const patient = await repos2.patients.create({ family: 'Traoré', given: 'Awa' } as never, ctx)
      expect(patient.id).toBeTruthy()
      // Scoped to this database: the tracker is a WeakMap keyed by the db object, so waiting here
      // cannot be satisfied by — or hang on — seals belonging to another test's database.
      const sealState = await awaitPendingChangeLogSeals(db2)
      expect(sealState.failures).toBe(1)

      // The in-memory counter is necessary but not sufficient — no production code reads it. The
      // telemetry event is what a real workstation surfaces, so this is what proves an operator
      // could learn about the failure.
      const failures = (await listTelemetry(db2)).filter((c) => c.code === 'audit.seal_failed')
      expect(failures).toHaveLength(1)
      expect(failures[0].errorName).toBe('QuotaExceededError')
    } finally {
      vi.restoreAllMocks()
      uninstallTelemetry()
      db2.close()
    }
  })
})
