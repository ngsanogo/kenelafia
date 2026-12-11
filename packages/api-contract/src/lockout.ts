/**
 * Login brute-force lockout shared by PWA and server. The PWA enforces it locally (offline
 * device retries never hit the server); the server repeats it for direct API callers.
 * Pure and clock-injected (`nowMs`).
 */

export const LOGIN_FREE_ATTEMPTS = 5
export const LOGIN_LOCK_BASE_MS = 30_000
export const LOGIN_LOCK_MAX_MS = 15 * 60_000

export interface LockoutEntry {
  failed: number
  /** Epoch ms — locked while `now < lockedUntil`. */
  lockedUntil?: number
}

export interface LockoutStatus {
  locked: boolean
  remainingMs: number
  failed: number
}

/** Lock duration after `failed` failures: 0 until free attempts used, then capped ×2 backoff. */
export function lockDurationMs(failed: number): number {
  if (failed <= LOGIN_FREE_ATTEMPTS) return 0
  const step = failed - LOGIN_FREE_ATTEMPTS
  return Math.min(LOGIN_LOCK_BASE_MS * 2 ** (step - 1), LOGIN_LOCK_MAX_MS)
}

export function lockoutStatus(entry: LockoutEntry | undefined, nowMs: number): LockoutStatus {
  const failed = entry?.failed ?? 0
  const remainingMs = Math.max(0, (entry?.lockedUntil ?? 0) - nowMs)
  return { locked: remainingMs > 0, remainingMs, failed }
}

export function afterFailure(entry: LockoutEntry | undefined, nowMs: number): LockoutEntry {
  const failed = (entry?.failed ?? 0) + 1
  const duration = lockDurationMs(failed)
  return duration > 0 ? { failed, lockedUntil: nowMs + duration } : { failed }
}

export function afterSuccess(): LockoutEntry {
  return { failed: 0 }
}
