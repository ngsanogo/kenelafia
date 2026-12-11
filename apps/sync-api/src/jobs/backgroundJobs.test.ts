/**
 * The periodic-work registry against a real PostgreSQL.
 *
 * Two of these tests are the reason the change exists, and neither can be written without a
 * database: that a retention sweep runs for a facility sending NO traffic, and that two workers
 * racing for the same job produce exactly one run. The second is a claim about PostgreSQL's row
 * locking, so simulating it in memory would prove nothing about the statement that ships.
 *
 * Requires PostgreSQL (`requireDatabase`) — a suite finishing in a few milliseconds here means the
 * database was absent and nothing ran.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { createPool, databaseUrl, runMigrations } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import {
  type BackgroundJob,
  JOB_LEASE_MINUTES,
  claimJob,
  completeJob,
  failJob,
  listBackgroundJobs,
  registerBackgroundJobs,
  runDueJobs,
} from './backgroundJobs.js'
import { encryptPayload, singleKeyring } from '../crypto/payloadCrypto.js'
import { purgeExpiredTombstones } from '../sites/entityPurge.js'
import { withTenant } from '../db/db.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const RUN = randomUUID().slice(0, 8)
const JOB = `test-job-${RUN}`
const SITE = `bgjob-site-${RUN}`

describe('background job registry (PostgreSQL integration)', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  afterAll(async () => {
    // `entity_purges` is the feed a purge queues for the workstations and it
    // references `sites` — deleting the site first fails on the foreign key.
    await pool.query('DELETE FROM entity_purges WHERE site_id = $1', [SITE])
    await pool.query('DELETE FROM entities WHERE site_id = $1', [SITE])
    await pool.query('DELETE FROM sites WHERE id = $1', [SITE])
    await pool.query('DELETE FROM background_jobs WHERE name LIKE $1', [`test-job-%`])
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query('DELETE FROM background_jobs WHERE name = $1', [JOB])
  })

  /** Seed one job, due now. Inserted directly: the app role deliberately cannot INSERT here. */
  async function seedJob(intervalMinutes = 60, dueAt = `now() - interval '1 second'`): Promise<void> {
    // `now() - 1s` (not bare `now()`): Docker's Postgres clock can sit a few ms AHEAD of the Node
    // process that then claims with `new Date()`. A next_run stamped at DB-now then fails
    // `next_run <= $jsNow` and every concurrent claim returns null — a false red under load.
    await pool.query(
      `INSERT INTO background_jobs (name, interval_minutes, next_run) VALUES ($1, $2, ${dueAt})`,
      [JOB, intervalMinutes],
    )
  }

  it('registers jobs idempotently and leaves operator settings alone', async () => {
    const jobs: BackgroundJob[] = [{ name: JOB, intervalMinutes: 60, run: () => Promise.resolve(0) }]
    await registerBackgroundJobs(pool, jobs)
    // An operator pauses it and re-spaces it — the reason the schedule is data at all.
    await pool.query('UPDATE background_jobs SET active = false, interval_minutes = 5 WHERE name = $1', [
      JOB,
    ])
    await registerBackgroundJobs(pool, jobs)

    const row = (await listBackgroundJobs(pool)).find((j) => j.name === JOB)
    expect(row?.active, 'a redeploy silently re-enabled a job the operator paused').toBe(false)
    expect(row?.interval_minutes).toBe(5)
  })

  it('claims a due job exactly once — two workers racing produce one run', async () => {
    await seedJob()
    const now = new Date()
    // Genuinely concurrent, on separate connections: this is a claim about PostgreSQL serialising
    // the UPDATE, and a sequential await would prove nothing about it.
    const claims = await Promise.all(Array.from({ length: 5 }, () => claimJob(pool, JOB, now)))
    expect(claims.filter(Boolean)).toHaveLength(1)
  })

  it('does not claim a job that is not due yet', async () => {
    await seedJob(60, `now() + interval '1 hour'`)
    expect(await claimJob(pool, JOB, new Date())).toBeNull()
  })

  it('does not claim a paused job', async () => {
    await seedJob()
    await pool.query('UPDATE background_jobs SET active = false WHERE name = $1', [JOB])
    expect(await claimJob(pool, JOB, new Date())).toBeNull()
  })

  it('a live lease blocks a second worker; an EXPIRED lease is stolen by the next one', async () => {
    await seedJob()
    const now = new Date()
    expect(await claimJob(pool, JOB, now)).not.toBeNull()
    // Still within the lease: the job is someone else's.
    expect(await claimJob(pool, JOB, new Date(now.getTime() + 60_000))).toBeNull()

    // The holder died. A boolean `running` flag would park this job forever — which is the whole
    // reason the column is a lease and not a flag.
    const afterLease = new Date(now.getTime() + (JOB_LEASE_MINUTES + 1) * 60_000)
    expect(await claimJob(pool, JOB, afterLease)).not.toBeNull()
  })

  it('completing a job releases the lease and schedules the next run', async () => {
    await seedJob(30)
    const now = new Date()
    await claimJob(pool, JOB, now)
    await completeJob(pool, JOB, now, 30)

    const row = (await listBackgroundJobs(pool)).find((j) => j.name === JOB)!
    expect(row.lock_expires_at).toBeNull()
    expect(row.last_success_at).not.toBeNull()
    expect(row.last_error).toBeNull()
    expect(row.next_run.getTime()).toBeGreaterThan(now.getTime() + 29 * 60_000)
    // Released AND not due: the next tick must not immediately re-run it.
    expect(await claimJob(pool, JOB, new Date(now.getTime() + 60_000))).toBeNull()
  })

  it('a failure records the error and does NOT advance last_success_at', async () => {
    await seedJob(30)
    const now = new Date()
    await claimJob(pool, JOB, now)
    await failJob(pool, JOB, now, 30, 'BoomError')

    const row = (await listBackgroundJobs(pool)).find((j) => j.name === JOB)!
    expect(row.last_error).toBe('BoomError')
    // The metric exposes last_success_at. If a failure advanced it, "time since last success" would
    // report a healthy sweep for a job that has not succeeded once.
    expect(row.last_success_at).toBeNull()
    expect(row.lock_expires_at).toBeNull()
  })

  it('runDueJobs records a throwing job as failed and keeps going', async () => {
    await seedJob()
    const ran = await runDueJobs(
      pool,
      [
        {
          name: JOB,
          intervalMinutes: 60,
          run: () => Promise.reject(new Error('sweep exploded')),
        },
      ],
      new Date(),
    )
    expect(ran).toEqual([JOB])
    const row = (await listBackgroundJobs(pool)).find((j) => j.name === JOB)!
    expect(row.last_error).toBe('Error')
    expect(row.last_success_at).toBeNull()
  })

  describe('a sweep reaches a site that sends no traffic at all', () => {
    const KEYRING = singleKeyring('bgjob-test-payload-secret-min32chars!!')

    beforeEach(async () => {
      await pool.query(
        `INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'bgjob-test', 'BGJ')
         ON CONFLICT (id) DO NOTHING`,
        [SITE],
      )
      await pool.query('DELETE FROM entities WHERE site_id = $1', [SITE])
    })

    afterEach(async () => {
      await pool.query('DELETE FROM entities WHERE site_id = $1', [SITE])
    })

    it('strips PHI from a tombstone on a site that never opens a connection', async () => {
      // A facility closed for months, sending no push: the registry must still sweep it, rather
      // than let its deleted records keep their PHI past the declared retention.
      const id = randomUUID()
      const deletedAt = new Date(Date.now() - 400 * 86_400_000).toISOString()
      const sealed = encryptPayload(KEYRING, SITE, {
        id,
        kind: 'Patient',
        del: 1,
        deletedAt,
        family: 'PHI-THAT-MUST-GO',
      })
      await pool.query(
        `INSERT INTO entities (site_id, entity_type, id, payload, version, updated_at_hlc, deleted_at)
         VALUES ($1, 'Patient', $2, $3, 1, $4, $5)`,
        [SITE, id, JSON.stringify(sealed), `hlc-${id}`, deletedAt],
      )

      // No HTTP request anywhere in this test: the sweep is driven by the registry alone.
      process.env.SYNC_PAYLOAD_SECRET = 'bgjob-test-payload-secret-min32chars!!'
      const result = await withTenant(pool, SITE, (client) =>
        purgeExpiredTombstones(client, SITE, new Date(), 30),
      )
      expect(result.purged).toBe(1)
      expect(result.unreadable).toBe(0)

      const { rows } = await pool.query<{ payload: unknown }>(
        'SELECT payload FROM entities WHERE site_id = $1 AND id = $2',
        [SITE, id],
      )
      expect(JSON.stringify(rows[0].payload)).not.toContain('PHI-THAT-MUST-GO')
    })
  })
})
