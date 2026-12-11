import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { DB_SCHEMA_VERSION, ENTITY_TABLE, openDb } from './schema'

let dbName = ''
afterEach(async () => {
  if (dbName) await Dexie.delete(dbName)
  dbName = ''
})

describe('local database schema', () => {
  it('declares a store for every entity the repositories bind to', async () => {
    dbName = `test-schema-${Math.random().toString(36).slice(2)}`
    const db = openDb(dbName)
    await db.open()
    const stores = new Set(db.tables.map((t) => t.name))
    for (const table of Object.values(ENTITY_TABLE)) expect(stores, table).toContain(table)
    db.close()
  })

  it('upgrades a database left by an earlier declaration, keeping its rows', async () => {
    // Opening an older IndexedDB must upgrade in place (fewer stores, removed index, obsolete store).
    dbName = `test-schema-upgrade-${Math.random().toString(36).slice(2)}`
    const earlier = new Dexie(dbName)
    earlier.version(DB_SCHEMA_VERSION - 1).stores({
      patients: 'id, &readableId, del, familyNormalized',
      users: 'id, del, name',
      beds: 'id, code',
    })
    await earlier.open()
    await earlier.table('patients').put({ id: 'p1', readableId: 'CSK-26-0001', del: 0 })
    earlier.close()

    const db = openDb(dbName)
    await db.open()
    expect(db.verno).toBe(DB_SCHEMA_VERSION)
    expect((await db.patients.get('p1'))?.readableId).toBe('CSK-26-0001')
    expect(db.backendDB().objectStoreNames.contains('beds')).toBe(false)
    await db.waitlistEntries.put({ id: 'w1', del: 0 } as never)
    expect(await db.waitlistEntries.count()).toBe(1)
    db.close()
  })
})
