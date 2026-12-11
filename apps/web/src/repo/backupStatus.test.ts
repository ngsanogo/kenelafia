import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { assessLocalBackupRisk, readLastBackupAt, recordBackupTaken } from './backupStatus'

/**
 * What these tests cover: the READ side (what the workstation knows about its own exposure). The
 * rule itself is proven as pure logic in `domain/backupRisk.test.ts` — not replayed here.
 */

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const NOW = '2026-07-16T12:00:00.000Z'
const daysAgo = (n: number): string => new Date(Date.parse(NOW) - n * 86_400_000).toISOString()

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

/** Creates a patient (hence a `pending` outbox entry), then forces its timestamp. */
async function unsyncedChangeAt(at: string): Promise<void> {
  const p = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Mamadou'],
      gender: 'male',
      birthDate: '2020-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  const entry = await db.changeLog.where('entityId').equals(p.id).first()
  await db.changeLog.update(entry!.seq!, { wallClock: at })
}

beforeEach(async () => {
  dbName = `test-backup-status-${dbCounter++}`
  db = openDb(dbName)
  // Repositories built with a DEK, as in production: without a key, the repository writes in the
  // clear (repository.ts:308), so every sealed field reads back off the raw row and the suite
  // stays green over broken code.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('recordBackupTaken', () => {
  it('remembers the last backup, and overwrites it (idempotent)', async () => {
    expect(await readLastBackupAt(db)).toBeUndefined()
    await recordBackupTaken(db, daysAgo(3))
    expect(await readLastBackupAt(db)).toBe(daysAgo(3))
    await recordBackupTaken(db, daysAgo(1))
    expect(await readLastBackupAt(db)).toBe(daysAgo(1))
  })
})

describe('assessLocalBackupRisk', () => {
  it('pristine database: nothing to report', async () => {
    expect(await assessLocalBackupRisk(db, NOW)).toEqual({
      level: 'ok',
      atRiskCount: 0,
      atRiskDays: 0,
    })
  })

  it('counts a genuinely unsynced change and how old it is', async () => {
    await unsyncedChangeAt(daysAgo(4))
    const risk = await assessLocalBackupRisk(db, NOW)
    expect(risk.atRiskCount).toBe(1)
    expect(risk.atRiskDays).toBe(4)
    expect(risk.level).toBe('danger')
  })

  it('a later backup puts the work out of harm’s way', async () => {
    await unsyncedChangeAt(daysAgo(4))
    await recordBackupTaken(db, daysAgo(2))
    expect((await assessLocalBackupRisk(db, NOW)).level).toBe('ok')
  })

  it('a change ACKED by the server is no longer at risk', async () => {
    await unsyncedChangeAt(daysAgo(4))
    expect((await assessLocalBackupRisk(db, NOW)).atRiskCount).toBe(1)
    // The server accepted it → the server (and its continuous database archive) now holds it.
    const entry = await db.changeLog.toCollection().first()
    await db.changeLog.update(entry!.seq!, { syncState: 'acked' })
    expect((await assessLocalBackupRisk(db, NOW)).atRiskCount).toBe(0)
  })

  it('a change whose push ERRORED counts as exposed (it exists nowhere else)', async () => {
    await unsyncedChangeAt(daysAgo(2))
    const entry = await db.changeLog.toCollection().first()
    await db.changeLog.update(entry!.seq!, { syncState: 'error' })
    expect((await assessLocalBackupRisk(db, NOW)).atRiskCount).toBe(1)
  })
})
