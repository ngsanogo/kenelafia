/**
 * Coverage is derived from `ENTITY_TABLE`, never listed by hand: a hand-written list stops
 * growing with the schema, and nothing then flags the entities it is missing.
 *
 * The two tests below close that class of gap:
 *  1. coverage is derived from `ENTITY_TABLE` and every exclusion is justified;
 *  2. a row written to EVERY backed-up table survives an export → restore round trip.
 *
 * The second is the one that counts: it does not compare two lists, it exercises the product.
 */
import { describe, expect, it, afterEach } from 'vitest'
import Dexie from 'dexie'
import { ENTITY_TABLE, openDb, type EntityTableName, type KenelafiaDB } from '@/repo/db/schema'
import { TABLE_READ_PERMISSION } from '@/repo/db/readGuardMiddleware'
import { SCHEMA_VERSION } from '@kenelafia/domain/syncMeta'
import type { SyncMeta } from '@kenelafia/domain/syncMeta'
import {
  BACKED_UP_ENTITY_TABLES,
  BACKUP_READ_SCOPE,
  collectBackup,
  restoreBackup,
  type BackupBundle,
} from './backup'
import { canonicalJson, sha256Hex } from '@/core/keyvault'

/**
 * The expected set is independent of the production code: deriving it from
 * `BACKED_UP_ENTITY_TABLES` itself would make the round-trip test a tautology, conforming to
 * whatever the code backs up instead of denouncing an entity it forgot. It is derived here from
 * `ENTITY_TABLE` minus the single exclusion this test accepts, so touching coverage forces you to
 * touch this line, deliberately.
 */
const EXPECTED_EXCLUSIONS: readonly EntityTableName[] = ['debugRecords']

const MUST_BE_BACKED_UP: readonly EntityTableName[] = (Object.values(ENTITY_TABLE) as EntityTableName[])
  .filter((t) => !EXPECTED_EXCLUSIONS.includes(t))
  .sort()

let counter = 0
const opened: KenelafiaDB[] = []

function freshDb(): KenelafiaDB {
  const db = openDb(`backup-coverage-${Date.now()}-${counter++}`)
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

/**
 * Minimal but VALID row for any entity table: the `SyncMeta` skeleton is enough for the LWW merge
 * of `restoreBackup`, which only reads `id` and `updatedAtHlc`. `readableId` is filled in because
 * `patients` carries a unique index on it (`schema.ts:274`).
 */
/** Table name → `EntityKind`. The `kind` carried by a row is the entity, never the table. */
const KIND_OF_TABLE = Object.fromEntries(
  Object.entries(ENTITY_TABLE).map(([kind, table]) => [table, kind]),
) as Record<EntityTableName, SyncMeta['kind']>

function rowFor(table: EntityTableName, index: number): SyncMeta & Record<string, unknown> {
  const at = '2026-07-19T10:00:00.000Z'
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    kind: KIND_OF_TABLE[table],
    siteId: 'site-1',
    originDeviceId: 'device-1',
    version: 1,
    createdAt: at,
    createdBy: 'user-1',
    createdDevice: 'device-1',
    updatedAt: at,
    updatedBy: 'user-1',
    updatedDevice: 'device-1',
    updatedAtHlc: `1000000000000:${String(index).padStart(4, '0')}:device-1`,
    deletedAt: null,
    del: 0,
    schemaVersion: SCHEMA_VERSION,
    readableId: `COV-26-${String(index).padStart(4, '0')}`,
  }
}

describe('backup coverage', () => {
  it('covers every ENTITY_TABLE entity, except explicitly justified exclusions', () => {
    // If this test turns red, it is not the test that needs adjusting — it is an entity that was
    // added without deciding whether it deserves to survive the loss of the device.
    //
    // SORTED comparison on both sides: this test is about COVERAGE, not about order — which has its
    // own oracle below and answers a different need (degradation).
    expect([...BACKED_UP_ENTITY_TABLES].sort()).toEqual([...MUST_BE_BACKED_UP].sort())
  })

  it('restores the anchor tables FIRST, so an interrupted restore degrades well', () => {
    // Dexie enforces no referential integrity: the order is not a technical constraint, it is a
    // degradation constraint. An interrupted restore must leave patients without their clinical
    // data, never orphaned allergies and appointments. Bare alphabetical sorting started with
    // `allergies`.
    const order = [...BACKED_UP_ENTITY_TABLES]
    expect(order[0]).toBe('patients')
    expect(order.indexOf('patients')).toBeLessThan(order.indexOf('appointments'))
    expect(order.indexOf('patients')).toBeLessThan(order.indexOf('allergies'))
    expect(order.indexOf('encounters')).toBeLessThan(order.indexOf('observations'))
  })

  it('declares the read permission of every backed-up table (exact elevation)', () => {
    // `runAsSystem` is fail-closed: an undeclared permission makes the export fail part-way
    // through. Without this test, adding an entity carrying a new permission would break the
    // backup — at runtime, at the user's site, and not in CI.
    const required = new Set(
      MUST_BE_BACKED_UP.map((table) => TABLE_READ_PERMISSION[table]).filter(Boolean),
    )
    const declared = new Set<string>(BACKUP_READ_SCOPE.permits)
    expect([...required].filter((p) => !declared.has(p))).toEqual([])

    // And not the other way round: an elevation granting more than it reads is an open door.
    expect([...declared].filter((p) => !required.has(p as never))).toEqual([])
  })

  it('a row written to EVERY backed-up table survives export -> restore', async () => {
    const source = freshDb()
    for (const [index, table] of MUST_BE_BACKED_UP.entries()) {
      await source.table(table).put(rowFor(table, index))
    }

    const payload = await collectBackup(source)

    // The backup must CARRY every table: a truncated payload would produce an empty restore with
    // nothing signalling it.
    for (const table of MUST_BE_BACKED_UP) {
      expect(payload[table], `table absente de la sauvegarde : ${table}`).toHaveLength(1)
    }

    const bundle: BackupBundle = {
      format: 'kenelafia-backup',
      v: 1,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: '2026-07-19T10:00:00.000Z',
      deviceId: 'device-1',
      digest: await sha256Hex(canonicalJson(payload)),
      counts: {},
      payload,
    }

    const target = freshDb()
    const stats = await restoreBackup(target, bundle)
    expect(stats.applied).toBeGreaterThanOrEqual(MUST_BE_BACKED_UP.length)

    for (const table of MUST_BE_BACKED_UP) {
      const restored = await target.table(table).toArray()
      expect(restored, `table perdue à la restauration : ${table}`).toHaveLength(1)
    }
  })

  it('still restores a backup written BEFORE this fix (missing tables)', async () => {
    // A backup you can no longer read back is not a backup: the old flat format carried only eight
    // entity tables, the other keys did not exist at all.
    const legacyPayload = {
      patients: [rowFor('patients', 900)],
      changeLog: [],
      singletons: [],
      readableIdCounters: [],
    } as unknown as BackupBundle['payload']

    const bundle: BackupBundle = {
      format: 'kenelafia-backup',
      v: 1,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: '2026-07-19T10:00:00.000Z',
      deviceId: 'device-1',
      digest: await sha256Hex(canonicalJson(legacyPayload)),
      counts: {},
      payload: legacyPayload,
    }

    const target = freshDb()
    const stats = await restoreBackup(target, bundle)
    expect(stats.applied).toBe(1)
    expect(await target.patients.count()).toBe(1)
    expect(await target.invoices.count()).toBe(0)
  })
})
