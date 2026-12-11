import type { MiddlewareHandler } from 'hono'
import { problem } from './problem.js'
import { errorCode, errorName, log } from './observability.js'

/**
 * Bound how long ANY handler may run, and answer with a problem document when it does not finish.
 *
 * Why this is not `serverOptions.requestTimeout`: Node's `requestTimeout` bounds *receiving* the
 * request and stops applying once the last body byte has arrived, so a handler that then stalls on
 * non-SQL I/O — a half-open object store, a socket to something that never answers — holds its
 * socket indefinitely. SQL is already capped (`db.ts`) and object storage too (`storage/s3.ts`);
 * this is the backstop for everything else, including the next dependency someone adds without a
 * timeout.
 *
 * What it does and does not do. It RELEASES THE SOCKET and gives the workstation something to read:
 * a `request.timeout` (503) with the trace id and a `Retry-After`, rather than a connection that
 * disappears. It does NOT cancel the handler — JavaScript has no way to — so the work continues in
 * the background until it settles on its own; every inner budget in `timeouts.ts` exists so that it
 * does. The socket, which is the scarce resource under a fifty-workstation sync, is freed either
 * way.
 *
 * Fail-closed: nothing is written and no success is reported. A mutating request that times out has
 * an UNKNOWN outcome from the client's point of view, which is why push is idempotent by
 * `change_id` — the workstation retrying a timed-out push is a no-op if the first one landed.
 */
export function requestDeadline(budgetMs: number): MiddlewareHandler {
  return async (c, next) => {
    let timer: NodeJS.Timeout | undefined
    const running = next()
    const expired = Symbol('expired')
    try {
      const outcome = await Promise.race([
        running.then(() => undefined),
        new Promise<typeof expired>((resolve) => {
          timer = setTimeout(() => resolve(expired), budgetMs)
          timer.unref()
        }),
      ])
      if (outcome !== expired) return
      // The handler is still running and will settle later. `index.ts` exits the process on an
      // unhandled rejection, so the abandoned promise MUST carry a handler from here on — without
      // this line a slow object store would take the API down instead of timing out one request.
      running.catch((err: unknown) => {
        log('error', 'request_deadline_late_failure', {
          error: errorName(err),
          code: errorCode(err),
        })
      })
      log('warn', 'request_deadline_exceeded', { method: c.req.method, budgetMs })
      // Seconds, per RFC 9110. Rounded up: `Retry-After: 0` invites an immediate retry into the
      // same stall.
      c.header('Retry-After', String(Math.ceil(budgetMs / 1000)))
      return problem(c, 'request.timeout')
    } finally {
      clearTimeout(timer)
    }
  }
}
