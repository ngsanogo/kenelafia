import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { purgeFeedPage } from '../sync/service.js'
import { seedSignedInSite, openTestPool } from '../sync/testHelpers.js'
import { erasePatientSubject } from './entityPurge.js'
import { lockFacilityWrites } from './siteIdentity.js'

/**
 * The erasure feed's numbers (ADR 0021): a workstation reads the erasures after the last number it
 * read, so a number must never land behind one already read, whatever the order of the commits or a
 * restore.
 */
let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

async function newSite(): Promise<string> {
  return (await seedSignedInSite(pool)).siteId
}

/** Writes an erasure as `queuePurge` does, and returns its number. */
async function erase(db: pg.Pool | pg.PoolClient, siteId: string, entityId = randomUUID()) {
  const { rows } = await db.query<{ seq: string }>(
    `INSERT INTO entity_purges (site_id, entity_type, entity_id) VALUES ($1, 'Patient', $2)
     RETURNING seq::text AS seq`,
    [siteId, entityId],
  )
  return Number(rows[0]?.seq)
}

/** Waits, a bounded time, until some statement of this database waits on a lock. */
async function untilOneWaits(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
    if ((rows[0]?.n ?? 0) > 0) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('nothing waited on a lock')
}

async function inTransaction(): Promise<pg.PoolClient> {
  const client = await pool.connect()
  await client.query('BEGIN')
  return client
}

describe('erasures numbered like changes (ADR 0021)', () => {
  it('numbers an erasure after one still in flight, so no reader passes the first', async () => {
    const siteId = await newSite()
    const first = await inTransaction()
    const second = await inTransaction()
    try {
      const early = await erase(first, siteId)
      const late = erase(second, siteId)
      await untilOneWaits()
      // A workstation that reads now sees neither: it cannot move its cursor past the first.
      const meanwhile = await purgeFeedPage(pool, siteId, 0, 10)
      await first.query('COMMIT')
      const after = await late
      await second.query('COMMIT')

      expect(meanwhile.purges).toEqual([])
      expect(after).toBeGreaterThan(early)
    } finally {
      first.release()
      second.release()
    }
  })

  it('never numbers an erasure below one given before a restore', async () => {
    const siteId = await newSite()
    await erase(pool, siteId)
    // Last night's backup: the facility's counter, and the sequence's position where one numbers.
    const { rows: counter } = await pool.query<{ state: unknown }>(
      'SELECT row_to_json(s) AS state FROM site_sync_state s WHERE site_id = $1',
      [siteId],
    )
    const { rows: serial } = await pool.query<{ name: string | null }>(
      `SELECT pg_get_serial_sequence('entity_purges', 'seq') AS name`,
    )
    const sequence = serial[0]?.name ?? null
    const position = sequence
      ? (await pool.query<{ v: string }>(`SELECT last_value::text AS v FROM ${sequence}`)).rows[0]?.v
      : null
    const lostEntity = randomUUID()
    // A workstation read this erasure before the disk was lost.
    const read = await erase(pool, siteId, lostEntity)

    await pool.query('DELETE FROM entity_purges WHERE site_id = $1 AND entity_id = $2', [
      siteId,
      lostEntity,
    ])
    await pool.query('DELETE FROM site_sync_state WHERE site_id = $1', [siteId])
    await pool.query(
      'INSERT INTO site_sync_state SELECT * FROM json_populate_record(NULL::site_sync_state, $1)',
      [JSON.stringify(counter[0]?.state)],
    )
    if (sequence && position) await pool.query('SELECT setval($1, $2)', [sequence, position])
    // A restore takes minutes; here, the database clock passes the number read.
    await pool.query(
      `DO $$ BEGIN
         WHILE floor(extract(epoch FROM clock_timestamp()) * 1000) <= ${read} LOOP
           PERFORM pg_sleep(0.001);
         END LOOP;
       END $$`,
    )
    const afterRestore = randomUUID()
    const late = await erase(pool, siteId, afterRestore)
    const page = await purgeFeedPage(pool, siteId, read, 10)

    expect(late).toBeGreaterThan(read)
    expect(page.purges.map((p) => p.entityId)).toEqual([afterRestore])
  })

  it('lets a push and the erasure of the same record follow each other, never wait on each other', async () => {
    const siteId = await newSite()
    const patientId = randomUUID()
    const sealed = encryptPayload(requirePayloadKeyring(), siteId, {
      id: patientId,
      kind: 'Patient',
      siteId,
      del: 0,
    })
    await withTenant(pool, siteId, (client) =>
      client.query(
        `INSERT INTO entities (id, site_id, entity_type, subject_id, payload, version, updated_at_hlc)
         VALUES ($1, $2, 'Patient', $3, $4, 1, '000000000000001:00000:seed')`,
        [patientId, siteId, patientId, JSON.stringify(sealed)],
      ),
    )
    // A push holds the facility, then writes the record; the erasure starts in between.
    let erasure: Promise<{ purgedEntities: number }> | undefined
    await withTenant(pool, siteId, async (push) => {
      await lockFacilityWrites(push, siteId)
      erasure = withTenant(pool, siteId, (client) =>
        erasePatientSubject(client, siteId, patientId, new Date()),
      )
      await untilOneWaits()
      await push.query('UPDATE entities SET version = version + 1 WHERE site_id = $1 AND id = $2', [
        siteId,
        patientId,
      ])
    })

    expect((await erasure)?.purgedEntities).toBe(1)
  })
})
