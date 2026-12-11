import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories } from './repositories'
import type { WriteContext } from './repository'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { resealJournals } from './resealJournals'
import { hydrateAccessLogEntry, openChangeLogPatch } from './auditSeal'
import { ReadGuard } from '@/auth/readGuard'

/**
 * The sweep run after every unlock. It rewrites journal rows with a complete `put()`/`update()`,
 * so a field it forgets to carry over vanishes, and it runs at EVERY sign-in: these tests pin that
 * it seals without losing anything, that it touches nothing without a key, and that a second pass
 * changes nothing.
 */

let db: KenelafiaDB
let dbName: string
let kp: SessionKeyProvider

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
}

beforeEach(async () => {
  dbName = `test-reseal-${Date.now()}-${Math.random()}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
})

afterEach(async () => {
  vi.restoreAllMocks()
  db.close()
  await Dexie.delete(dbName)
})

/**
 * NB: `accessLog` has `++seq` (auto-increment) as its primary key, NOT `id`. Read back by `seq`
 * and require the row to EXIST first: a `get('log-1')` returns `undefined`, and every
 * `toBeUndefined()` below would then pass vacuously.
 */
async function seedAccessLog(): Promise<number> {
  return await db.accessLog.add({
    at: nowIso(),
    siteId: ctx.siteId,
    deviceId: ctx.deviceId,
    userId: ctx.userId,
    userName: 'Dr Traoré',
    action: 'record.read',
    targetId: 'pat-1',
    targetLabel: 'Konaté Aïssata',
    reason: 'consultation',
  } as never)
}

describe('resealJournals — with no key, it touches NOTHING', () => {
  it('a workstation still locked: no row modified, all-zero report', async () => {
    const seq = await seedAccessLog()
    const before = await db.accessLog.get(seq)

    expect(await resealJournals(db, kp, openGuard())).toEqual({
      changelogSealed: 0,
      accessLogSealed: 0,
    })
    expect(await db.accessLog.get(seq)).toEqual(before)
  })
})

describe('resealJournals — a create patch a power cut left disk-safe', () => {
  it('is sealed with the FULL payload, expanded from the entity envelope', async () => {
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    // The cut: the post-transaction seal never reaches the disk.
    const cut = vi
      .spyOn(db.changeLog, 'update')
      .mockImplementation(() => new Promise(() => {}) as ReturnType<typeof db.changeLog.update>)
    await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    // The seal runs in the background once the creation is done: wait until it reaches the cut, or
    // it could still land after the mock is gone, and there would be nothing left to repair.
    await vi.waitFor(() => expect(cut).toHaveBeenCalledOnce())
    vi.restoreAllMocks()
    const left = (await db.changeLog.orderBy('seq').toArray())[0]
    expect(left.patch?.family, 'the disk-safe patch holds no nominative field').toBeUndefined()

    const report = await resealJournals(db, kp, openGuard())
    expect(report.changelogSealed).toBe(1)

    const sealed = (await db.changeLog.orderBy('seq').toArray())[0]
    expect(sealed.patch).toBeUndefined()
    const patch = await openChangeLogPatch(kp.getDek(), sealed)
    expect(patch.family).toBe('Traoré')
    expect(patch.given).toEqual(['Awa'])
    expect(patch.readableId).toMatch(/^CSK-/)
  })
})

describe('resealJournals — the access log', () => {
  it('the user name and the target are sealed, but the audit trail stays traceable', async () => {
    kp.setDek(await importDek(generateDek()))
    const seq = await seedAccessLog()

    const report = await resealJournals(db, kp, openGuard())
    expect(report.accessLogSealed).toBe(1)

    const row = await db.accessLog.get(seq)
    expect(row).toBeDefined()
    // The identifying names go into the envelope…
    expect(row!.userName).toBeUndefined()
    expect(row!.targetLabel).toBeUndefined()
    expect(row!.reason).toBeUndefined()
    expect(row!.enc).toBeDefined()
    // …but who did what, when stays readable: that is the purpose of the log.
    expect(row!.userId).toBe(ctx.userId)
    expect(row!.action).toBe('record.read')
    expect(row!.targetId).toBe('pat-1')
    expect(row!.at).toBeTruthy()
  })

  it('the sealed name is RECOVERABLE — an unreadable audit trail is no better than an erased one', async () => {
    kp.setDek(await importDek(generateDek()))
    const seq = await seedAccessLog()
    await resealJournals(db, kp, openGuard())

    const row = await db.accessLog.get(seq)
    expect(row).toBeDefined()
    const clear = await hydrateAccessLogEntry(kp.getDek(), row!)
    expect(clear.userName).toBe('Dr Traoré')
    expect(clear.targetLabel).toBe('Konaté Aïssata')
    expect(clear.reason).toBe('consultation')
  })

  it('idempotent: a second pass seals nothing and changes nothing', async () => {
    kp.setDek(await importDek(generateDek()))
    const seq = await seedAccessLog()

    await resealJournals(db, kp, openGuard())
    const after1 = await db.accessLog.get(seq)
    expect(after1).toBeDefined()

    const report2 = await resealJournals(db, kp, openGuard())
    expect(report2).toEqual({ changelogSealed: 0, accessLogSealed: 0 })
    expect(await db.accessLog.get(seq)).toEqual(after1)
  })
})

/**
 * Bare Dexie here: no read-guard middleware is installed, so there is nothing to authorize — an
 * explicit `open` scope says so. The guard under a SESSION scope is covered by
 * `resealJournals.readGuard.test.ts`.
 */
function openGuard(): ReadGuard {
  const g = new ReadGuard()
  g.set({ kind: 'open', reason: 'unit test on a bare Dexie: no read guard is installed' })
  return g
}
