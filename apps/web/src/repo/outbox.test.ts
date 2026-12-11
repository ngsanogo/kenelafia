import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { pendingSyncCount, recoverOutbox, reviewSyncCount, acknowledgeReviewItem } from './outbox'
import { flowCategoryOf } from '@kenelafia/domain/changelog'
import type { WriteContext } from './repository'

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

beforeEach(async () => {
  dbName = `test-outbox-${dbCounter++}`
  db = openDb(dbName)
  // Built with a DEK, as in production: without one, writes fall back to plaintext and sealed
  // fields would read back fine even if sealing were broken.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('Outbox — state machine & flow category', () => {
  it('stamps the domain flow category onto every entry', async () => {
    await repos.debugRecords.create({ label: 'a', payload: 'p' }, ctx)
    const log = await db.changeLog.toArray()
    expect(log[0].category).toBe('system')
    expect(log[0].syncState).toBe('pending')
    expect(flowCategoryOf('Patient')).toBe('demographic')
    expect(flowCategoryOf('Observation')).toBe('clinical')
    expect(flowCategoryOf('FormDefinition')).toBe('config')
  })

  it('counts only syncable pending items (badge / sync engine)', async () => {
    await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    expect(await pendingSyncCount(db)).toBe(0)

    await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    expect(await pendingSyncCount(db)).toBe(1)
  })
})

describe('Outbox — recovery at boot (RecoveryTask)', () => {
  it('re-queues in-flight items that a power cut interrupted', async () => {
    const e = await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    // Simulates a send that was checked out and then cut off before the ACK.
    const entry = await db.changeLog.where('entityId').equals(e.id).first()
    await db.changeLog.update(entry!.seq!, {
      syncState: 'in-flight',
      nextAttemptAt: '2026-01-01T00:00:00Z',
    })
    expect((await db.changeLog.get(entry!.seq!))!.syncState).toBe('in-flight')

    const report = await recoverOutbox(db)
    expect(report.requeued).toBe(1)
    const back = await db.changeLog.get(entry!.seq!)
    expect(back!.syncState).toBe('pending')
    expect(back!.nextAttemptAt).toBeUndefined()
  })

  it('is idempotent and touches neither acked nor review items', async () => {
    const a = await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    const b = await repos.debugRecords.create({ label: 'b', payload: '2' }, ctx)
    const ea = await db.changeLog.where('entityId').equals(a.id).first()
    const eb = await db.changeLog.where('entityId').equals(b.id).first()
    await db.changeLog.update(ea!.seq!, { syncState: 'acked' })
    await db.changeLog.update(eb!.seq!, { syncState: 'review' })

    const first = await recoverOutbox(db)
    expect(first.requeued).toBe(0)
    expect(first.counts.acked).toBe(1)
    expect(first.review).toBe(1)
    // Running it again changes nothing further (idempotent).
    const second = await recoverOutbox(db)
    expect(second.requeued).toBe(0)
  })
})

describe('Outbox — reviewSyncCount (dead-letter badge)', () => {
  it('counts only syncable review items', async () => {
    await repos.debugRecords.create({ label: 'a', payload: '1' }, ctx)
    expect(await reviewSyncCount(db)).toBe(0)

    const e = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '1985-03-15',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const entry = await db.changeLog.where('entityId').equals(e.id).first()
    await db.changeLog.update(entry!.seq!, { syncState: 'review' })
    expect(await reviewSyncCount(db)).toBe(1)

    // Non-syncable entities in review should not be counted
    const debug = await repos.debugRecords.create({ label: 'b', payload: '2' }, ctx)
    const debugEntry = await db.changeLog.where('entityId').equals(debug.id).first()
    await db.changeLog.update(debugEntry!.seq!, { syncState: 'review' })
    expect(await reviewSyncCount(db)).toBe(1)
  })
})

describe('Outbox — acknowledgeReviewItem (settles a reviewed item)', () => {
  it('sets a review item to acked', async () => {
    const e = await repos.patients.create(
      {
        family: 'Sissoko',
        given: ['Ibrahim'],
        gender: 'male',
        birthDate: '1995-07-20',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const entry = await db.changeLog.where('entityId').equals(e.id).first()
    await db.changeLog.update(entry!.seq!, { syncState: 'review' })

    const found = await acknowledgeReviewItem(db, entry!.changeId)
    expect(found).toBe(true)
    const after = await db.changeLog.get(entry!.seq!)
    expect(after!.syncState).toBe('acked')
    expect(after!.nextAttemptAt).toBeUndefined()
    expect(after!.errorHash).toBeUndefined()
  })

  // Normal: the review queue is shared across the site; this device may never have seen it.
  it('returns false when this device holds no copy of the change', async () => {
    expect(await acknowledgeReviewItem(db, 'non-existent-id')).toBe(false)
  })

  it('leaves a non-review item untouched', async () => {
    const e = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1988-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const entry = await db.changeLog.where('entityId').equals(e.id).first()
    expect(await acknowledgeReviewItem(db, entry!.changeId)).toBe(false)
    expect((await db.changeLog.get(entry!.seq!))!.syncState).toBe('pending')
  })
})
