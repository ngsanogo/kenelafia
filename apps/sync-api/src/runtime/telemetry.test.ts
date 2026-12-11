import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { createPool, runMigrations, databaseUrl, withTenant } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import type { TelemetryCounterWire } from '@kenelafia/api-contract'
import {
  TELEMETRY_MAX_FUTURE_DAYS,
  TELEMETRY_MAX_PAST_DAYS,
  TELEMETRY_RETENTION_DAYS,
  isPlausibleTelemetryDay,
  purgeOldTelemetry,
  upsertTelemetryCounters,
} from './telemetry.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const NOW = new Date('2026-07-18T10:00:00.000Z')

function counter(over: Partial<TelemetryCounterWire> = {}): TelemetryCounterWire {
  return {
    epoch: '3f2a1b9c-0d4e-4f6a-8b1c-2d3e4f5a6b7c',
    day: '2026-07-18',
    code: 'error.boundary',
    module: 'prescription',
    role: 'Physician',
    errorName: 'TypeError',
    duration: '-',
    navigation: '-',
    appVersion: '0.1.0',
    engine: 'chromium-142',
    count: 1,
    ...over,
  }
}

/** Pure clock arithmetic — no database, so it runs even when PostgreSQL is absent. */
describe('telemetry day window', () => {
  it('accepts today and a recent past', () => {
    expect(isPlausibleTelemetryDay('2026-07-18', NOW)).toBe(true)
    expect(isPlausibleTelemetryDay('2026-07-01', NOW)).toBe(true)
  })

  it('accepts a small future offset, for timezone and mild skew', () => {
    expect(isPlausibleTelemetryDay('2026-07-19', NOW)).toBe(true)
    expect(isPlausibleTelemetryDay('2026-07-20', NOW)).toBe(true)
  })

  /**
   * The failure this exists to prevent. A workstation whose clock reads 2030 writes a row the
   * "older than 90 days" purge would NEVER reach: permanent litter, growing forever, in a table
   * whose entire justification is that it expires.
   */
  it('refuses a day from a wildly wrong clock', () => {
    expect(isPlausibleTelemetryDay('2030-01-01', NOW)).toBe(false)
    expect(isPlausibleTelemetryDay('2019-01-01', NOW)).toBe(false)
  })

  it('has a wide past window and a narrow future one', () => {
    expect(TELEMETRY_MAX_PAST_DAYS).toBeGreaterThan(365)
    expect(TELEMETRY_MAX_FUTURE_DAYS).toBeLessThan(7)
  })
})

describe('telemetry ingestion (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteA = `tel-a-${Date.now()}`
  const siteB = `tel-b-${Date.now()}`
  const deviceA = randomUUID()
  const deviceB = randomUUID()

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    // Refuses to run green against no database — an integration suite that silently skips is a lie.
    await requireDatabase(pool)
    await runMigrations(pool)
    for (const id of [siteA, siteB]) {
      await pool.query(
        `INSERT INTO sites (id, name, code_prefix) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
        [id, `Telemetry ${id}`, 'TEL'],
      )
    }
  })

  afterAll(async () => {
    await pool.query('DELETE FROM client_telemetry WHERE site_id = ANY($1)', [[siteA, siteB]])
    await pool.query('DELETE FROM sites WHERE id = ANY($1)', [[siteA, siteB]])
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query('DELETE FROM client_telemetry WHERE site_id = ANY($1)', [[siteA, siteB]])
  })

  async function countersFor(site: string): Promise<{ code: string; count: number }[]> {
    const res = await pool.query<{ code: string; count: number }>(
      'SELECT code, count FROM client_telemetry WHERE site_id = $1 ORDER BY code',
      [site],
    )
    return res.rows
  }

  it('stores a counter', async () => {
    const out = await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceA, [counter({ count: 5 })], NOW),
    )
    expect(out).toEqual({ accepted: 1, skipped: 0 })
    expect(await countersFor(siteA)).toEqual([{ code: 'error.boundary', count: 5 }])
  })

  /**
   * A workstation re-sends its running TOTAL, not a delta, so a replayed batch must be a no-op.
   * Without that, a flaky link would inflate every counter it retried.
   */
  it('is idempotent: replaying the same batch does not double the count', async () => {
    const batch = [counter({ count: 7 })]
    await withTenant(pool, siteA, (c) => upsertTelemetryCounters(c, siteA, deviceA, batch, NOW))
    await withTenant(pool, siteA, (c) => upsertTelemetryCounters(c, siteA, deviceA, batch, NOW))
    expect(await countersFor(siteA)).toEqual([{ code: 'error.boundary', count: 7 }])
  })

  it('takes the greater value when a later batch has grown', async () => {
    await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceA, [counter({ count: 3 })], NOW),
    )
    await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceA, [counter({ count: 9 })], NOW),
    )
    expect(await countersFor(siteA)).toEqual([{ code: 'error.boundary', count: 9 }])
  })

  /**
   * THE test that justifies `epoch` existing at all.
   *
   * A local purge restarts the counter at zero. `GREATEST` alone would keep the old maximum and
   * MASK every new crash until it beat the historical high — under-reporting failures precisely on
   * the workstation that just crashed hard enough to lose its database. A new epoch opens fresh
   * rows instead, so the reset is visible rather than swallowed.
   *
   * Written to fail if `epoch` were dropped from the key: that is the point.
   */
  it('does not hide new activity after a local reset (a lower count under a NEW epoch)', async () => {
    await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceA, [counter({ count: 40 })], NOW),
    )
    const afterReset = counter({ epoch: randomUUID(), count: 2 })
    await withTenant(pool, siteA, (c) => upsertTelemetryCounters(c, siteA, deviceA, [afterReset], NOW))

    const rows = await pool.query<{ epoch: string; count: number }>(
      'SELECT epoch, count FROM client_telemetry WHERE site_id = $1 ORDER BY count',
      [siteA],
    )
    expect(rows.rows.map((r) => r.count)).toEqual([2, 40])
  })

  it('reports the counters it skipped for an implausible day instead of losing them silently', async () => {
    const out = await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceA, [counter(), counter({ day: '2030-01-01' })], NOW),
    )
    expect(out).toEqual({ accepted: 1, skipped: 1 })
  })

  it('separates two devices of the same site', async () => {
    await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceA, [counter({ count: 2 })], NOW),
    )
    await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceB, [counter({ count: 5 })], NOW),
    )
    const res = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM client_telemetry WHERE site_id = $1',
      [siteA],
    )
    expect(res.rows[0].n).toBe('2')
  })

  /**
   * Isolation is enforced BELOW the application code. The architectural sweep in
   * tenantIsolation.test.ts already fails if the policy is missing; this probes the behaviour.
   */
  it('never lets one site read another site rows', async () => {
    await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceA, [counter({ count: 4 })], NOW),
    )
    const seenFromB = await withTenant(pool, siteB, async (c) => {
      const r = await c.query('SELECT count FROM client_telemetry')
      return r.rowCount
    })
    expect(seenFromB).toBe(0)
  })

  it('refuses to write a row into another tenant', async () => {
    await expect(
      withTenant(pool, siteB, (c) => upsertTelemetryCounters(c, siteA, deviceA, [counter()], NOW)),
    ).rejects.toThrow(/violates row-level security policy/)
  })

  it('purges counters past the retention window and keeps recent ones', async () => {
    const old = new Date(NOW.getTime())
    old.setUTCDate(old.getUTCDate() - TELEMETRY_RETENTION_DAYS - 5)
    // Each row is written with the clock it was PLAUSIBLE under: an old day is only acceptable
    // to a server whose own clock was old too. Sending both under one clock would (correctly) get
    // the recent one rejected as being in the future.
    await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(
        c,
        siteA,
        deviceA,
        [counter({ day: old.toISOString().slice(0, 10), count: 1 })],
        old,
      ),
    )
    await withTenant(pool, siteA, (c) =>
      upsertTelemetryCounters(c, siteA, deviceA, [counter({ count: 2 })], NOW),
    )
    const removed = await withTenant(pool, siteA, (c) => purgeOldTelemetry(c, NOW))
    expect(removed).toBe(1)
    expect(await countersFor(siteA)).toEqual([{ code: 'error.boundary', count: 2 }])
  })
})
