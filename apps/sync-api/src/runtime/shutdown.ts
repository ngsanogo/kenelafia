import { errorName, log } from './observability.js'

/**
 * How long in-flight requests get to finish after SIGTERM before their sockets are destroyed.
 *
 * `DRAIN + POOL_END` must stay under the orchestrator's kill deadline — compose `stop_grace_period`
 * (docker-compose.yml) — so the process exits on its own terms instead of being
 * SIGKILLed mid-close. `shutdown.test.ts` reads that file and fails when the sum stops fitting.
 */
export const SHUTDOWN_DRAIN_MS = 30_000

/**
 * How long `pool.end()` may take once the server is closed. It resolves only when every CHECKED-OUT
 * client is released, and after a forced drain the handlers whose sockets were destroyed are still
 * running and still hold theirs (a query may legitimately run to the 30 s `statement_timeout`). An
 * unbounded wait here would push the exit past the kill deadline and undo the drain budget entirely.
 */
export const POOL_END_BUDGET_MS = 5_000

/** The parts of the running process a shutdown touches, injected so every path runs on fake timers. */
export interface ShutdownDeps {
  server: { close: (onClosed: () => void) => void; closeAllConnections: () => void }
  pool: { end: () => Promise<void> }
  /** Stop scheduling background jobs. */
  stopJobs: () => void
  exit: (code: number) => void
  drainMs?: number
  poolEndMs?: number
}

/**
 * Build the SIGTERM/SIGINT handler: stop scheduling, drain, close the pool, exit — each step bounded.
 *
 *   1. Jobs stop first: a tick started now would open a connection on a pool about to close, turning
 *      a clean shutdown into a logged failure at every deploy.
 *   2. `server.close` stops accepting and waits for in-flight requests. A slow or stalled client must
 *      not hold the container forever, so after `drainMs` every socket is destroyed.
 *   3. `pool.end` gets `poolEndMs`, then the process exits regardless.
 *
 * Repeated signals are ignored, and `exit` is called exactly once whichever step finishes last.
 */
export function createShutdown(deps: ShutdownDeps): (signal: string) => void {
  const drainMs = deps.drainMs ?? SHUTDOWN_DRAIN_MS
  const poolEndMs = deps.poolEndMs ?? POOL_END_BUDGET_MS
  let started = false
  let exited = false
  let poolClosing = false

  const exitOnce = (): void => {
    if (exited) return
    exited = true
    deps.exit(0)
  }

  const closePool = (): void => {
    if (poolClosing) return
    poolClosing = true
    const poolTimer = setTimeout(() => {
      log('warn', 'pool_end_timeout', { budgetMs: poolEndMs })
      exitOnce()
    }, poolEndMs)
    poolTimer.unref()
    // A pool that fails to close is still a process that must exit — logged, never left to reject
    // into the fatal unhandled-rejection handler after we have already chosen a clean exit.
    void deps.pool
      .end()
      .catch((err: unknown) => log('warn', 'pool_end_failed', { error: errorName(err) }))
      .finally(exitOnce)
  }

  return (signal: string): void => {
    if (started) return
    started = true
    log('info', 'server_stopping', { signal })
    deps.stopJobs()
    const drainTimer = setTimeout(() => {
      log('warn', 'server_drain_timeout', { drainMs })
      deps.server.closeAllConnections()
      closePool()
    }, drainMs)
    drainTimer.unref()
    deps.server.close(() => {
      clearTimeout(drainTimer)
      closePool()
    })
  }
}
