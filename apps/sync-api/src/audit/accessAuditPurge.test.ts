/**
 * access_audit retention against PostgreSQL: old rows leave, recent stay, floor is schema-enforced.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { createPool, runMigrations, databaseUrl, withTenant } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import {
  ACCESS_AUDIT_RETENTION_DAYS_DEFAULT,
  ACCESS_AUDIT_RETENTION_FLOOR_DAYS,
  accessAuditRetentionDays,
  purgeOldAccessAudit,
} from './accessAuditPurge.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const SITE = `aap-${Date.now()}`

describe('purgeOldAccessAudit (PostgreSQL integration)', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'purge-test', 'PAP') ON CONFLICT (id) DO NOTHING`,
      [SITE],
    )
  })

  afterAll(async () => {
    await pool.query('DELETE FROM access_audit WHERE site_id = $1', [SITE])
    await pool.query('DELETE FROM sites WHERE id = $1', [SITE])
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query('DELETE FROM access_audit WHERE site_id = $1', [SITE])
  })

  it('deletes rows older than the retention window and keeps recent ones', async () => {
    const now = new Date('2026-07-22T12:00:00.000Z')
    const oldAt = new Date(now.getTime() - (ACCESS_AUDIT_RETENTION_DAYS_DEFAULT + 10) * 86_400_000)
    const recentAt = new Date(now.getTime() - 10 * 86_400_000)
    const oldId = randomUUID()
    const recentId = randomUUID()
    const deviceId = randomUUID()
    const userId = randomUUID()

    await withTenant(pool, SITE, async (client) => {
      await client.query(
        `INSERT INTO access_audit (id, site_id, device_id, user_id, action, at)
         VALUES ($1, $2, $3, $4, 'view-record', $5), ($6, $2, $3, $4, 'view-record', $7)`,
        [oldId, SITE, deviceId, userId, oldAt.toISOString(), recentId, recentAt.toISOString()],
      )
      const removed = await purgeOldAccessAudit(client, now)
      expect(removed).toBe(1)
      const { rows } = await client.query<{ id: string }>(
        'SELECT id FROM access_audit WHERE site_id = $1',
        [SITE],
      )
      expect(rows.map((r) => r.id)).toEqual([recentId])
    })
  })

  it('refuses to delete a recent row even when asked directly (the 90-day floor in the schema)', async () => {
    // Application role cannot erase recent history even with a hand-written DELETE (90-day floor).
    const recentAt = new Date(Date.now() - 10 * 86_400_000)
    const recentId = randomUUID()

    await withTenant(pool, SITE, async (client) => {
      await client.query(
        `INSERT INTO access_audit (id, site_id, device_id, user_id, action, at)
         VALUES ($1, $2, $3, $4, 'view-record', $5)`,
        [recentId, SITE, randomUUID(), randomUUID(), recentAt.toISOString()],
      )
      const res = await client.query('DELETE FROM access_audit WHERE id = $1', [recentId])
      expect(res.rowCount).toBe(0)

      const { rows } = await client.query('SELECT id FROM access_audit WHERE id = $1', [recentId])
      expect(rows).toHaveLength(1)
    })
  })

  it.each([
    { age: 89, deleted: 0 },
    { age: 91, deleted: 1 },
  ])(
    'a direct delete of a row $age days old removes $deleted row(s): the floor is 90 days',
    async ({ age, deleted }) => {
      const id = randomUUID()

      const removed = await withTenant(pool, SITE, async (client) => {
        await client.query(
          `INSERT INTO access_audit (id, site_id, device_id, user_id, action, at)
         VALUES ($1, $2, $3, $4, 'view-record', now() - make_interval(days => $5))`,
          [id, SITE, randomUUID(), randomUUID(), age],
        )
        return (await client.query('DELETE FROM access_audit WHERE id = $1', [id])).rowCount
      })

      expect(removed).toBe(deleted)
    },
  )

  it('never lets a configured window drop under the floor', () => {
    const previous = process.env.ACCESS_AUDIT_RETENTION_DAYS
    try {
      process.env.ACCESS_AUDIT_RETENTION_DAYS = '30'
      // Under the floor the DB refuses deletes; without the clamp the sweep would report a clean 0.
      expect(accessAuditRetentionDays()).toBe(ACCESS_AUDIT_RETENTION_FLOOR_DAYS)

      process.env.ACCESS_AUDIT_RETENTION_DAYS = '365'
      expect(accessAuditRetentionDays()).toBe(365)
    } finally {
      if (previous === undefined) delete process.env.ACCESS_AUDIT_RETENTION_DAYS
      else process.env.ACCESS_AUDIT_RETENTION_DAYS = previous
    }
  })
})
