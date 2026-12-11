/**
 * A duplicate readable number must not abort synchronization: `readableId` is allocated by a
 * purely local counter and the server enforces no uniqueness on it, so two offline workstations
 * can mint the same one. Replays the pull's exact `table.bulkPut(rows)` call (`pull.ts:169`),
 * since a row-by-row `put` would not share its transactional behaviour.
 */
import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SCHEMA_VERSION } from '@kenelafia/domain/syncMeta'
import type { SyncMeta } from '@kenelafia/domain/syncMeta'

let counter = 0
const opened: KenelafiaDB[] = []

function freshDb(): KenelafiaDB {
  const db = openDb(`readable-id-${Date.now()}-${counter++}`)
  opened.push(db)
  return db
}

afterEach(async () => {
  while (opened.length > 0) {
    const db = opened.pop()
    if (!db) continue
    db.close()
    await Dexie.delete(db.name)
  }
})

function row(id: string, readableId: string, hlcCounter: string): SyncMeta & { readableId: string } {
  const at = '2026-07-19T10:00:00.000Z'
  return {
    id,
    kind: 'Patient',
    siteId: 'site-1',
    originDeviceId: 'device-1',
    version: 1,
    createdAt: at,
    createdBy: 'user-1',
    createdDevice: 'device-1',
    updatedAt: at,
    updatedBy: 'user-1',
    updatedDevice: 'device-1',
    updatedAtHlc: `1000000000000:${hlcCounter}:device-1`,
    del: 0,
    schemaVersion: SCHEMA_VERSION,
    readableId,
  } as SyncMeta & { readableId: string }
}

describe('readableId collision', () => {
  it('a pull carrying two patients with the SAME readableId does not abort', async () => {
    const db = freshDb()
    const local = row('11111111-1111-4111-8111-111111111111', 'CSK-26-0001', '0001')
    await db.patients.bulkPut([local as never])

    // Workstation B created its patient offline, with the same local counter.
    const fromOtherStation = row('22222222-2222-4222-8222-222222222222', 'CSK-26-0001', '0002')

    await expect(db.patients.bulkPut([fromOtherStation as never])).resolves.toBeDefined()

    // Both records coexist: this is a display duplicate, to be handled by a record merge
    // — never by halting replication.
    expect(await db.patients.count()).toBe(2)
    const both = await db.patients.where('readableId').equals('CSK-26-0001').toArray()
    expect(both).toHaveLength(2)
  })

  it('the same collision on invoices does not abort either', async () => {
    const db = freshDb()
    const a = { ...row('33333333-3333-4333-8333-333333333333', 'F-26-0001', '0003'), kind: 'Invoice' }
    const b = { ...row('44444444-4444-4444-8444-444444444444', 'F-26-0001', '0004'), kind: 'Invoice' }
    await db.invoices.bulkPut([a as never])
    await expect(db.invoices.bulkPut([b as never])).resolves.toBeDefined()
    expect(await db.invoices.count()).toBe(2)
  })

  it('identity still rests on the id: the same id is replaced, not duplicated', async () => {
    const db = freshDb()
    const id = '55555555-5555-4555-8555-555555555555'
    await db.patients.bulkPut([row(id, 'CSK-26-0009', '0005') as never])
    await db.patients.bulkPut([row(id, 'CSK-26-0009', '0006') as never])
    expect(await db.patients.count()).toBe(1)
  })
})
