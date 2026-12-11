import type pg from 'pg'
import { lockDurationMs, lockoutStatus, type LockoutEntry } from '@kenelafia/api-contract'

/**
 * Server-side login brute-force lockout — backstop for callers that bypass the
 * PWA's own lockout by calling /facility/login, /platform/login, /ecosystem/login or
 * /ecosystem/enter directly.
 *
 * Same decision policy as the client (shared in @kenelafia/api-contract). State persists in
 * `login_attempts`, read/written on the owner connection (login has no tenant context yet).
 *
 * On lockout the caller gets the ordinary `auth.invalid_credentials` (not a distinct "locked" code):
 * a legitimate user is already stopped earlier by the client lockout, so anyone reaching here is
 * almost certainly attacking — and telling them precisely when to retry would only help them.
 */

/**
 * `facility-mfa` counts wrong second-factor codes per person, keyed by user id rather
 * than username. A scope of its own, so no username — whatever characters a server-side account
 * row may carry — can share a counter with someone's second factor.
 *
 * `ecosystem` counts wrong account passwords (login, enter, prove-again), keyed by the normalised
 * login with site_id '' — same empty-site convention as `platform`.
 */
export type LoginScope =
  'facility' | 'platform' | 'facility-mfa' | 'ecosystem' | 'ecosystem-mfa' | 'platform-mfa'

async function readEntry(
  pool: pg.Pool,
  scope: LoginScope,
  siteId: string,
  username: string,
): Promise<LockoutEntry | undefined> {
  const { rows } = await pool.query<{ failed: number; locked_until: Date | null }>(
    'SELECT failed, locked_until FROM login_attempts WHERE scope = $1 AND site_id = $2 AND username = $3',
    [scope, siteId, username],
  )
  const row = rows[0]
  if (!row) return undefined
  return {
    failed: row.failed,
    lockedUntil: row.locked_until ? row.locked_until.getTime() : undefined,
  }
}

/** True when this account is currently locked and the password must NOT even be checked. */
export async function isLoginLocked(
  pool: pg.Pool,
  scope: LoginScope,
  siteId: string,
  username: string,
): Promise<boolean> {
  const entry = await readEntry(pool, scope, siteId, username)
  return lockoutStatus(entry, Date.now()).locked
}

/** Record one failed attempt, advancing the backoff tier. */
export async function recordLoginFailure(
  pool: pg.Pool,
  scope: LoginScope,
  siteId: string,
  username: string,
): Promise<void> {
  // Atomic increment: a read-modify-write would let a concurrent burst of attempts all read
  // failed=0 and each write it back as 1, so the counter never accumulates and the lock never
  // triggers. Postgres evaluates `login_attempts.failed + 1` against the current row under the lock
  // ON CONFLICT takes, so N concurrent failures reach N.
  const { rows } = await pool.query<{ failed: number }>(
    `INSERT INTO login_attempts (scope, site_id, username, failed, updated_at)
     VALUES ($1, $2, $3, 1, now())
     ON CONFLICT (scope, site_id, username)
       DO UPDATE SET failed = login_attempts.failed + 1, updated_at = now()
     RETURNING failed`,
    [scope, siteId, username],
  )
  const failed = rows[0]?.failed ?? 1
  const duration = lockDurationMs(failed)
  if (duration > 0) {
    await pool.query(
      'UPDATE login_attempts SET locked_until = $4 WHERE scope = $1 AND site_id = $2 AND username = $3',
      [scope, siteId, username, new Date(Date.now() + duration)],
    )
  }
}

/** Clear the counter after a successful login. */
export async function recordLoginSuccess(
  pool: pg.Pool,
  scope: LoginScope,
  siteId: string,
  username: string,
): Promise<void> {
  // Deleting the row is the same state as afterSuccess() (failed: 0) and keeps the table small.
  await pool.query('DELETE FROM login_attempts WHERE scope = $1 AND site_id = $2 AND username = $3', [
    scope,
    siteId,
    username,
  ])
}
