import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context, Next } from 'hono'
import type pg from 'pg'
import {
  accessEndState,
  facilityDay,
  hasPermission,
  type Permission,
  type PermissionOverrides,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring, requireTokenPepper } from '../config.js'
import { withTenant } from '../db/db.js'
import { loadUserOverrides } from '../sync/apply/authz.js'
import { setContextUser } from '../runtime/observability.js'
import { problem } from '../runtime/problem.js'

export function hashToken(token: string): string {
  return createHmac('sha256', requireTokenPepper()).update(token).digest('hex')
}

export function verifyTokenHash(token: string, storedHash: string): boolean {
  const computed = hashToken(token)
  try {
    return timingSafeEqual(Buffer.from(computed, 'hex'), Buffer.from(storedHash, 'hex'))
  } catch {
    return false
  }
}

export function newToken(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * Device token lifetime. Refreshed on use (sliding window), so only an IDLE device past this
 * expires — an actively-syncing workstation never logs out.
 *
 * 14 days (was 90): a stolen bearer should not remain valid for a fiscal quarter. Active devices
 * refresh within the last 3 days of the window (see DEVICE_TOKEN_REFRESH_MS).
 */
const DEVICE_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000 // 14 days
/** Extend the token only when less than this remains — a rare write, not one per request. */
const DEVICE_TOKEN_REFRESH_MS = 3 * 24 * 60 * 60 * 1000 // 3 days

/** Absolute expiry for a token minted now. */
export function deviceTokenExpiry(nowMs: number = Date.now()): Date {
  return new Date(nowMs + DEVICE_TOKEN_TTL_MS)
}

export interface AuthContext {
  deviceId: string
  siteId: string
  /**
   * The user who signed in to obtain this token, and their CURRENT role — resolved by joining
   * facility_users on every request, never trusted from the client.
   *
   * Null for a device enrolled through /api/v1/enroll with no user signed in yet: it holds no role,
   * fails every role check, and — holding no person session — reaches only the device-bearer-only
   * routes of `personSessionScope.ts`. Fail-closed on purpose. `role` is also null when the bound
   * user's account row is gone.
   *
   * Read fresh each request rather than frozen into the token: demoting a user takes effect at
   * once, without waiting for them to sign in again.
   */
  userId: string | null
  role: string | null
  /**
   * Live `facility_users.session_epoch` for the bound user, or null when no user is bound.
   * Compared to the person JWT `sv` claim.
   */
  sessionEpoch: number | null
}

interface DeviceBearerRow {
  id: string
  site_id: string
  token_hash: string
  user_id: string | null
  role: string | null
  expires_at: Date
  site_status: string
  site_time_zone: string | null
  user_deactivated_at: Date | null
  user_access_ends_on: string | null
  user_session_epoch: number | null
}

/**
 * The workstation a bearer token belongs to, its site, and its bound person's live role.
 *
 * As the owner, by necessity: the token is what NAMES the site, so no tenant can be set before
 * this read — a named exception in `rlsScope.ts`. One statement, so every authenticated request
 * pays one round trip for its identity; what it reads of `facility_users` is the bound person's
 * role, deactivation, last day and session epoch, matched on the device's own `site_id`.
 */
async function findDeviceBearer(pool: pg.Pool, tokenHash: string): Promise<DeviceBearerRow[]> {
  const { rows } = await pool.query<{
    id: string
    site_id: string
    token_hash: string
    user_id: string | null
    role: string | null
    expires_at: Date
    site_status: string
    site_time_zone: string | null
    user_deactivated_at: Date | null
    user_access_ends_on: string | null
    user_session_epoch: number | null
  }>(
    `SELECT d.id, d.site_id, d.token_hash, d.user_id, u.role, d.expires_at, s.status AS site_status,
            s.config->>'timeZone' AS site_time_zone,
            u.deactivated_at AS user_deactivated_at,
            u.access_ends_on::text AS user_access_ends_on,
            u.session_epoch AS user_session_epoch
     FROM devices d
     JOIN sites s ON s.id = d.site_id
     LEFT JOIN facility_users u ON u.site_id = d.site_id AND u.user_id = d.user_id
     WHERE d.token_hash = $1`,
    [tokenHash],
  )
  return rows
}

export function authMiddleware(pool: pg.Pool) {
  return async (c: Context, next: Next) => {
    const header = c.req.header('Authorization')
    if (!header?.startsWith('Bearer ')) {
      return problem(c, 'auth.missing_token')
    }
    const token = header.slice('Bearer '.length)
    const tokenHash = hashToken(token)
    const rows = await findDeviceBearer(pool, tokenHash)
    if (rows.length === 0) {
      // Not a live workstation. A revoked one is told so, to erase what it holds — but only for a
      // token that had not expired anyway, and only after the same constant-time check a live token
      // gets, so the answer is earned by holding the token itself.
      const revoked = await pool.query<{ token_hash: string }>(
        `SELECT token_hash FROM revoked_device_tokens
          WHERE token_hash = $1 AND expires_at > now()`,
        [tokenHash],
      )
      if (revoked.rows[0] && verifyTokenHash(token, revoked.rows[0].token_hash)) {
        return problem(c, 'auth.device_revoked')
      }
      return problem(c, 'auth.invalid_token')
    }
    if (!verifyTokenHash(token, rows[0].token_hash)) {
      return problem(c, 'auth.invalid_token')
    }
    // Token expiry: an expired token is exactly as invalid as an unknown one.
    const expiresAt = rows[0].expires_at
    const nowMs = Date.now()
    if (expiresAt.getTime() < nowMs) {
      return problem(c, 'auth.invalid_token')
    }
    // Site suspension must stop an ALREADY-enrolled device immediately, not just block new logins.
    // Enrollment and facility login already refuse a non-active site (status 'suspended'/'deleted');
    // this closes the same gate on the authenticated data path (sync push/pull, audit, /facility/*).
    // Device rows are left intact (unlike deleteSite) so a later reactivation restores service
    // without re-enrolment. Fail-closed: anything but 'active' stops.
    if (rows[0].site_status !== 'active') {
      return problem(c, 'site.suspended')
    }
    // A deactivated member loses the server at once, on every workstation bound to them —
    // not only on the one where the administrator pressed the button. The person is cut, not the
    // workstation: another member signing in on it re-binds the device and is served normally.
    if (rows[0].user_id && rows[0].user_deactivated_at) {
      return problem(c, 'auth.user_deactivated')
    }
    // Past the person's last day on the facility's wall clock, the same cut, told apart: the
    // administrator gives it back by moving the date, with no new password.
    const today = facilityDay(rows[0].site_time_zone, nowMs)
    if (rows[0].user_id && accessEndState(rows[0].user_access_ends_on, today) === 'ended') {
      return problem(c, 'auth.user_access_ended')
    }
    c.set('auth', {
      deviceId: rows[0].id,
      siteId: rows[0].site_id,
      userId: rows[0].user_id,
      role: rows[0].role,
      sessionEpoch: rows[0].user_id == null ? null : (rows[0].user_session_epoch ?? 0),
    } satisfies AuthContext)
    c.set('dbPool', pool)
    // Sliding window: extend the token while it is being used, but only when it is getting close to
    // expiry — a write roughly once per month per device, not one per request.
    if (expiresAt.getTime() - nowMs < DEVICE_TOKEN_REFRESH_MS) {
      await pool.query('UPDATE devices SET expires_at = $2 WHERE id = $1', [
        rows[0].id,
        deviceTokenExpiry(nowMs),
      ])
    }
    // The caller is known from here on: stamp the trace so every later log line
    // says who it was acting for.
    if (rows[0].user_id) setContextUser(rows[0].user_id)
    await next()
    return
  }
}

export function getAuth(c: Context): AuthContext {
  return c.get('auth') as AuthContext
}

/**
 * Live UserPolicy exceptions for this request, loaded once and reused by every gate on it.
 * Empty when the device has no bound user. A missing pool (a handler that ran outside
 * `authMiddleware`) refuses rather than skipping them.
 */
export async function overridesForRequest(c: Context): Promise<PermissionOverrides | null> {
  const cached = c.get('userOverrides') as PermissionOverrides | undefined
  if (cached) return cached
  const auth = getAuth(c)
  if (!auth.userId) {
    const none: PermissionOverrides = { grant: [], revoke: [] }
    c.set('userOverrides', none)
    return none
  }
  const pool = c.get('dbPool') as pg.Pool | undefined
  if (!pool) return null
  const overrides = await withTenant(pool, auth.siteId, (client) =>
    loadUserOverrides(client, auth.siteId, auth.userId, requirePayloadKeyring()),
  )
  c.set('userOverrides', overrides)
  return overrides
}

/**
 * Does the signed-in person hold `permission`: their role, read afresh, with their live exceptions?
 * For a route that serves both answers; one that refuses uses {@link requirePermission}.
 */
export async function holdsPermission(c: Context, permission: Permission): Promise<boolean> {
  const auth = getAuth(c)
  if (auth.role === null) return false
  const overrides = await overridesForRequest(c)
  return overrides !== null && hasPermission(auth.role, permission, overrides)
}

/**
 * SERVER-SIDE RBAC gate, shared across every route group.
 *
 * Returns a `403 auth.role_required` Response when the signed-in person does not hold `permission`
 * (their role with their live UserPolicy exceptions), or `null` to let the handler proceed. Gating on the
 * PERMISSION that names the act — never on a hand-written role list — makes each route enforce
 * the RBAC SSOT (`packages/api-contract/src/rbac.ts`) and one decision only. The role is resolved
 * fresh from the database each request (`auth.role`); `role=null` fails every permission.
 */
export async function requirePermission(c: Context, permission: Permission): Promise<Response | null> {
  return (await holdsPermission(c, permission)) ? null : problem(c, 'auth.role_required')
}
