import { toErrorNameBucket } from '@kenelafia/api-contract'

/**
 * The only sanctioned way to put a failure on the browser console.
 * Production: scope plus a bucketed exception name (never the message). Development keeps the full object.
 * A choke point is checkable; a review-comment convention is not — see `consoleNoPhi.test.ts`.
 */

/** Scope plus the bucketed exception name. Never a message, never a payload. */
function safeLabel(scope: string, err: unknown): string {
  return `[${scope}] ${toErrorNameBucket(err instanceof Error ? err.name : undefined)}`
}

/** Report a failure. `detail` is development-only and never formatted into the production line. */
export function logFailure(scope: string, err: unknown, detail?: unknown): void {
  if (import.meta.env.DEV) {
    // eslint-disable-next-line no-console -- development build: full detail for whoever is debugging
    console.error(`[${scope}]`, err, detail)
    return
  }
  // eslint-disable-next-line no-console -- production: closed vocabulary, no message, no payload
  console.error(safeLabel(scope, err))
}

/** Same contract as `logFailure`, at warning level. */
export function warnFailure(scope: string, err: unknown): void {
  if (import.meta.env.DEV) {
    // eslint-disable-next-line no-console -- development build: full detail for whoever is debugging
    console.warn(`[${scope}]`, err)
    return
  }
  // eslint-disable-next-line no-console -- production: closed vocabulary, no message, no payload
  console.warn(safeLabel(scope, err))
}
