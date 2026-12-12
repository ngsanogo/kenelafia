import type pg from 'pg'
import type { FacilityUserInfo, ProblemCode } from '@kenelafia/api-contract'
import {
  InvalidSiteSecurityError,
  accessEndState,
  facilityDay,
  isAccountIdle,
  parsePasswordHash,
  parseSiteSecuritySettings,
  verifyPasswordConstantTime,
} from '@kenelafia/api-contract'
import { withTenant } from '../../db/db.js'
import { findSiteByInstallationKey } from './siteInfo.js'

export async function verifyFacilityUser(
  pool: pg.Pool,
  siteId: string,
  username: string,
  password: string,
): Promise<FacilityUserInfo | null> {
  const normalized = username.trim().toLowerCase()
  // Credential reads run under the tenant role (RLS): even a
  // bug in a WHERE clause could not read another facility's password hashes.
  // Password verification (Argon2id) happens OUTSIDE withTenant so no pool
  // connection is held during the CPU-bound KDF.
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{
      user_id: string
      name: string
      username: string
      role: string
      password_hash: unknown
    }>(
      `SELECT user_id, name, username, role, password_hash
     FROM facility_users WHERE site_id = $1 AND LOWER(username) = $2`,
      [siteId, normalized],
    ),
  )
  const account = rows[0]
  const stored = account ? parsePasswordHash(account.password_hash) : null
  // Spends the same KDF when no account answers to this name: an unknown username must not be faster
  // than a wrong password (login timing enumeration).
  const proven = await verifyPasswordConstantTime(password, stored)
  if (!account || !proven) return null
  return {
    userId: account.user_id,
    name: account.name,
    username: account.username,
    role: account.role,
  }
}

/**
 * Why the facility no longer lets this person in — deactivated, past their last day, or unused for
 * longer than the facility allows — or null when it does. A person with no account is refused.
 *
 * Only reads. The last day and the idle delay close a door and write nothing: `deactivated_at`
 * follows the `User` record, so a deactivation written here would be lifted by the next edit of
 * that record (ADR 0002, ADR 0004). Unreadable security settings refuse: the idle delay they hold
 * is unknown.
 */
export async function facilityUserClosure(
  pool: pg.Pool,
  siteId: string,
  userId: string,
  nowMs: number = Date.now(),
): Promise<
  | 'auth.user_deactivated'
  | 'auth.user_access_ended'
  | 'auth.account_inactive'
  | 'site.security_corrupt'
  | null
> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{
      role: string
      deactivated_at: Date | null
      access_ends_on: string | null
      last_active_at: Date
      time_zone: string | null
      security_settings: unknown
    }>(
      `SELECT u.role, u.deactivated_at, u.access_ends_on::text AS access_ends_on,
              GREATEST(u.last_successful_login_at, u.idle_clock_started_at) AS last_active_at,
              s.config->>'timeZone' AS time_zone, s.security_settings
         FROM facility_users u JOIN sites s ON s.id = u.site_id
        WHERE u.site_id = $1 AND u.user_id = $2`,
      [siteId, userId],
    ),
  )
  const account = rows[0]
  if (!account || account.deactivated_at != null) return 'auth.user_deactivated'
  const today = facilityDay(account.time_zone, nowMs)
  if (accessEndState(account.access_ends_on, today) === 'ended') return 'auth.user_access_ended'
  try {
    const { inactiveAccountDays } = parseSiteSecuritySettings(account.security_settings)
    const used = { role: account.role, lastActiveMs: account.last_active_at.getTime() }
    return isAccountIdle(used, inactiveAccountDays, nowMs) ? 'auth.account_inactive' : null
  } catch (err) {
    if (err instanceof InvalidSiteSecurityError) return 'site.security_corrupt'
    throw err
  }
}

export async function deviceIsUnknown(
  pool: pg.Pool,
  siteId: string,
  deviceId: string,
): Promise<boolean> {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM devices WHERE site_id = $1 AND id = $2',
    [siteId, deviceId],
  )
  return rows.length === 0
}

/**
 * Sites that already have this username.
 * Owner connection on purpose: login has no tenant yet, same as `findSiteByInstallationKey` — a
 * named exception in `../../tenancy/rlsScope.ts`. Only site ids leave this function.
 */
async function findSiteIdsForUsername(pool: pg.Pool, username: string): Promise<string[]> {
  const normalized = username.trim().toLowerCase()
  const { rows } = await pool.query<{ site_id: string }>(
    'SELECT site_id FROM facility_users WHERE LOWER(username) = $1',
    [normalized],
  )
  return rows.map((row) => row.site_id)
}

/**
 * When one username exists on several sites, walk them with a real password proof. Cap the walk so
 * a common identifier cannot turn login into a cross-tenant KDF flood.
 */
const MAX_USERNAME_SITE_CANDIDATES = 8

export async function resolveSiteIdForLogin(
  pool: pg.Pool,
  input: { siteId?: string; username: string; password: string; installationKey?: string },
): Promise<{ ok: true; siteId: string } | { ok: false; code: ProblemCode }> {
  const explicit = input.siteId?.trim() ?? ''
  if (explicit) return { ok: true, siteId: explicit }

  const key = input.installationKey?.trim()
  if (key) {
    const found = await findSiteByInstallationKey(pool, key)
    if (!found) return { ok: false, code: 'enroll.invalid_installation_key' }
    return { ok: true, siteId: found.id }
  }

  const candidates = await findSiteIdsForUsername(pool, input.username)
  if (candidates.length === 1) return { ok: true, siteId: candidates[0] }
  if (candidates.length === 0 || candidates.length > MAX_USERNAME_SITE_CANDIDATES) {
    await verifyPasswordConstantTime(input.password, null)
    return { ok: false, code: 'auth.invalid_credentials' }
  }

  const matches: string[] = []
  for (const candidate of candidates) {
    const user = await verifyFacilityUser(pool, candidate, input.username, input.password)
    if (user) matches.push(candidate)
  }
  if (matches.length === 1) return { ok: true, siteId: matches[0] }
  return { ok: false, code: 'auth.invalid_credentials' }
}
