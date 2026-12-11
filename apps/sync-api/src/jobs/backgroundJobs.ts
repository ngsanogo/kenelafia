/**
 * The periodic-work registry: jobs declared in data, claimed under a lease that expires. Runs
 * every retention sweep on its own schedule, independent of whether any facility sends traffic —
 * a quiet facility's data must still age out on time.
 *
 * The two properties that make this safe to run from every replica at once, with no leader
 * election and no coordination service:
 *
 * - **Claiming is one atomic UPDATE.** `WHERE name = $1 AND (lock_expires_at IS NULL OR
 *   lock_expires_at < now())` — PostgreSQL serialises the row, so exactly one caller gets the
 *   `RETURNING` row and every other caller gets zero rows and moves on.
 * - **The lease expires.** A worker killed mid-sweep does not park the job forever, which is
 *   precisely what a boolean `running` flag would do: the next tick past the lease steals it. A
 *   retention sweep that silently stops is worse than one that never existed, because the registry
 *   still lists it.
 */
import type pg from 'pg'
import { errorName, log } from '../runtime/observability.js'

/**
 * How long a claim is held before another worker may steal it.
 *
 * Longer than any sweep should take, short enough that a killed worker does not block the job for
 * an operator-visible time. A sweep that legitimately exceeds it will have its job stolen and run
 * twice concurrently — which every sweep here tolerates (they are `DELETE … WHERE` over a window),
 * but which is a reason to keep sweeps bounded rather than to raise this number quietly.
 */
export const JOB_LEASE_MINUTES = 15

/** A job the registry knows how to run. */
export interface BackgroundJob {
  readonly name: string
  readonly intervalMinutes: number
  /** Runs against a pool, NOT a tenant-scoped client: a sweep must reach every site. */
  readonly run: (pool: pg.Pool, now: Date) => Promise<number>
}

export interface JobRow {
  name: string
  active: boolean
  interval_minutes: number
  next_run: Date
  lock_expires_at: Date | null
  last_started_at: Date | null
  last_success_at: Date | null
  last_error: string | null
}

/**
 * Insert every known job, once, without disturbing an operator's settings.
 *
 * `ON CONFLICT DO NOTHING` and not `DO UPDATE`: `active` and `interval_minutes` are the operator's
 * to change (that is why they live in a table), and a deploy that reset them would make the
 * registry a decoration. A job whose default interval genuinely changes needs a migration saying so.
 */
export async function registerBackgroundJobs(
  pool: pg.Pool,
  jobs: readonly BackgroundJob[],
): Promise<void> {
  for (const job of jobs) {
    await pool.query(
      `INSERT INTO background_jobs (name, interval_minutes, next_run)
       VALUES ($1, $2, now())
       ON CONFLICT (name) DO NOTHING`,
      [job.name, job.intervalMinutes],
    )
  }
}

/**
 * Claim one due job, atomically, or return null.
 *
 * `active AND next_run <= now()` selects the work; the lease clause decides who gets it. Both live
 * in the same statement on purpose — reading then updating would let two workers read the same row
 * before either wrote.
 */
export async function claimJob(pool: pg.Pool, name: string, now: Date): Promise<JobRow | null> {
  const { rows } = await pool.query<JobRow>(
    `UPDATE background_jobs
        SET lock_expires_at = $2::timestamptz + ($3 || ' minutes')::interval,
            last_started_at = $2::timestamptz,
            updated_at      = now()
      WHERE name = $1
        AND active
        AND next_run <= $2::timestamptz
        AND (lock_expires_at IS NULL OR lock_expires_at < $2::timestamptz)
      RETURNING *`,
    [name, now.toISOString(), String(JOB_LEASE_MINUTES)],
  )
  return rows[0] ?? null
}

/** Release a claim after a successful run, and schedule the next one. */
export async function completeJob(
  pool: pg.Pool,
  name: string,
  now: Date,
  intervalMinutes: number,
): Promise<void> {
  await pool.query(
    `UPDATE background_jobs
        SET lock_expires_at = NULL,
            last_success_at = $2::timestamptz,
            last_error      = NULL,
            next_run        = $2::timestamptz + ($3 || ' minutes')::interval,
            updated_at      = now()
      WHERE name = $1`,
    [name, now.toISOString(), String(Math.max(intervalMinutes, 1))],
  )
}

/**
 * Release a claim after a failure, and schedule a retry.
 *
 * The lease is released rather than left to expire: a failed job should be retried on the normal
 * cadence, not blocked for the remainder of a lease it no longer holds. `last_success_at` is
 * deliberately NOT touched — it is what the metric exposes, and an operator watching "time since
 * last success" must see the gap grow.
 */
export async function failJob(
  pool: pg.Pool,
  name: string,
  now: Date,
  intervalMinutes: number,
  error: string,
): Promise<void> {
  await pool.query(
    `UPDATE background_jobs
        SET lock_expires_at = NULL,
            last_error      = $4,
            next_run        = $2::timestamptz + ($3 || ' minutes')::interval,
            updated_at      = now()
      WHERE name = $1`,
    [name, now.toISOString(), String(Math.max(intervalMinutes, 1)), error],
  )
}

/** Every registered job, for the metrics seam and any operator surface. */
export async function listBackgroundJobs(pool: pg.Pool): Promise<JobRow[]> {
  const { rows } = await pool.query<JobRow>('SELECT * FROM background_jobs ORDER BY name')
  return rows
}

/**
 * Run one tick: claim each due job and execute it.
 *
 * Sequential, not parallel: these are `DELETE` sweeps over shared tables, and running four of them
 * at once on one server buys nothing while competing for the same connections.
 *
 * @returns the names of the jobs this tick actually ran
 */
export async function runDueJobs(
  pool: pg.Pool,
  jobs: readonly BackgroundJob[],
  now: Date,
): Promise<string[]> {
  const ran: string[] = []
  for (const job of jobs) {
    const claimed = await claimJob(pool, job.name, now)
    if (!claimed) continue
    ran.push(job.name)
    try {
      const affected = await job.run(pool, now)
      await completeJob(pool, job.name, new Date(), claimed.interval_minutes)
      log('info', 'background_job_completed', { job: job.name, affected })
    } catch (err) {
      // Named, never swallowed: a sweep that fails must leave a trace an operator can act on, and
      // `last_success_at` must keep ageing so the metric shows the gap.
      const name = errorName(err)
      await failJob(pool, job.name, new Date(), claimed.interval_minutes, name)
      log('error', 'background_job_failed', { job: job.name, error: name })
    }
  }
  return ran
}
