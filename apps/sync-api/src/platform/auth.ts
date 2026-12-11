import type { Context, Next } from 'hono'
import type pg from 'pg'
import { hashToken, verifyTokenHash } from '../auth/auth.js'
import { problem } from '../runtime/problem.js'

export interface PlatformAuthContext {
  operatorId: string
  username: string
  /** When this session was minted. Destructive acts require it to be recent. */
  authenticatedAt: Date
}

/** Same window as a facility step-up: a password proof older than this is not enough. */
const PLATFORM_STEP_UP_MS = 15 * 60 * 1000

export function requirePlatformFreshAuth(c: Context, nowMs: number = Date.now()): Response | null {
  const auth = getPlatformAuth(c)
  const age = nowMs - auth.authenticatedAt.getTime()
  if (!Number.isFinite(age) || age < 0 || age > PLATFORM_STEP_UP_MS) {
    return problem(c, 'auth.step_up_required')
  }
  return null
}

const SESSION_HOURS = 8

export function sessionExpiry(): Date {
  return new Date(Date.now() + SESSION_HOURS * 60 * 60 * 1000)
}

export function platformAuthMiddleware(pool: pg.Pool) {
  return async (c: Context, next: Next) => {
    const header = c.req.header('Authorization')
    if (!header?.startsWith('Bearer ')) {
      return problem(c, 'auth.missing_token')
    }
    const token = header.slice('Bearer '.length)
    const tokenHash = hashToken(token)
    const { rows } = await pool.query<{
      operator_id: string
      username: string
      token_hash: string
      created_at: Date
    }>(
      `SELECT ps.token_hash, ps.operator_id, ps.created_at, po.username
       FROM platform_sessions ps
       JOIN platform_operators po ON po.id = ps.operator_id
       WHERE ps.token_hash = $1 AND ps.expires_at > now()`,
      [tokenHash],
    )
    if (rows.length === 0) return problem(c, 'auth.invalid_token')
    if (!verifyTokenHash(token, rows[0].token_hash)) {
      return problem(c, 'auth.invalid_token')
    }
    c.set('platformAuth', {
      operatorId: rows[0].operator_id,
      username: rows[0].username,
      authenticatedAt: rows[0].created_at,
    } satisfies PlatformAuthContext)
    await next()
    return
  }
}

export function getPlatformAuth(c: Context): PlatformAuthContext {
  return c.get('platformAuth') as PlatformAuthContext
}

export async function purgeExpiredPlatformSessions(pool: pg.Pool): Promise<void> {
  await pool.query('DELETE FROM platform_sessions WHERE expires_at <= now()')
}
