/**
 * The clock behind the registry.
 *
 * An in-process interval, deliberately, rather than a `crond` container. Two reasons:
 *
 * - A cron container needs something to hit, which means an HTTP route that triggers sweeps. That
 *   route is a new authenticated surface at best, and an unauthenticated one — a lever for making
 *   the server sweep on demand — at worst. The registry needs no route at all.
 * - It would exist only in the Compose deployment. `pnpm dev` would need its own copy of the
 *   schedule, duplicating the one already kept in the database.
 *
 * Running the ticker in every replica is safe because claiming is a single atomic UPDATE guarded by
 * an expiring lease (`backgroundJobs.ts`): N tickers produce one run, and a replica killed
 * mid-sweep releases its job to the next one. That is what makes an in-process scheduler correct
 * here rather than merely convenient.
 */
import type pg from 'pg'
import { type BackgroundJob, runDueJobs } from './backgroundJobs.js'
import { errorName, log } from '../runtime/observability.js'

/**
 * How often the registry is consulted — not how often a job runs (that is `interval_minutes`).
 *
 * One minute: fine-grained enough that an operator lowering an interval sees it take effect
 * promptly, cheap enough to be invisible (one indexed UPDATE per registered job, four today).
 */
const TICK_INTERVAL_MS = 60_000

export interface JobTicker {
  stop: () => void
}

/**
 * Start ticking. Returns a handle whose `stop` must be called on shutdown.
 *
 * The timer is `unref`'d so it can never hold the process open during a graceful shutdown — a
 * background sweep must not be the reason a deploy hangs.
 */
export function startBackgroundJobTicker(
  pool: pg.Pool,
  jobs: readonly BackgroundJob[],
  intervalMs: number = TICK_INTERVAL_MS,
): JobTicker {
  let running = false

  const tick = async (): Promise<void> => {
    // A tick that overruns must not stack on the next one: the lease would protect the database,
    // but the process would still pile up concurrent sweeps against itself.
    if (running) return
    running = true
    try {
      await runDueJobs(pool, jobs, new Date())
    } catch (err) {
      // `runDueJobs` already records per-job failures; reaching here means the registry itself is
      // unreachable. Log and keep ticking — the next tick may find the database back.
      log('error', 'background_job_tick_failed', { error: errorName(err) })
    } finally {
      running = false
    }
  }

  const timer = setInterval(() => void tick(), intervalMs)
  timer.unref()
  // Run one tick immediately: a server that has been down long enough for jobs to fall due should
  // catch up at boot, not one interval later.
  void tick()

  return {
    stop: () => clearInterval(timer),
  }
}
