import type pg from 'pg'
import type { FacilityUserInfo, ProblemCode } from '@kenelafia/api-contract'
import {
  InvalidSiteSecurityError,
  accessEndState,
  facilityDay,
  isAccountIdle,
  parsePasswordHash,
  parseSiteSecuritySettings,
  verifyPassword,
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
  const facilityStored = rows.length > 0 ? parsePasswordHash(rows[0].password_hash) : null
  if (facilityStored && (await verifyPassword(password, facilityStored))) {
    return {
      userId: rows[0].user_id,
      name: rows[0].name,
      username: rows[0].username,
      role: rows[0].role,
    }
  }

  const bootstrap = await withTenant(pool, siteId, (client) =>
    client.query<{
      admin_user_id: string
      name: string
      username: string
      role: string
      password_hash: unknown
    }>(
      `SELECT admin_user_id, name, username, role, password_hash
     FROM site_bootstrap_admins WHERE site_id = $1 AND LOWER(username) = $2`,
      [siteId, normalized],
    ),
  )
  const row = bootstrap.rows[0]
  const bootstrapStored = row ? parsePasswordHash(row.password_hash) : null
  if (!bootstrapStored || !(await verifyPassword(password, bootstrapStored))) {
    // No account by this name authenticated. If NEITHER lookup spent a real KDF — the username
    // matches no facility user and no bootstrap admin — burn an equal-cost decoy KDF so an unknown
    // username is not faster than a wrong password (login timing enumeration). When a real hash
    // WAS verified above (an existing account with a wrong password), the cost is already spent;
    // burning again would make that case the SLOW one and reopen the channel in reverse.
    if (!facilityStored && !bootstrapStored) await verifyPasswordConstantTime(password, null)
    return null
  }

  /**
   * Promote the bootstrap admin into `facility_users`, from the row as it stands NOW.
   *
   * Writing back the values captured by the earlier SELECT, in a separate transaction, would risk
   * resurrecting a superseded password: between that read and this write the bootstrap credential
   * can change — a platform operator rotating it is exactly the kind of act that happens under an
   * admin who is mid-login — and a stale write would bring the old password back as a live
   * facility credential. An expired secret coming back to life is a security regression, not an
   * ordinary lost-update race.
   *
   * So the values are re-read inside the writing statement, guarded on the password hash we
   * actually authenticated against. `INSERT … SELECT … WHERE password_hash = $3` is a
   * compare-and-swap: if the credential moved under us, the SELECT yields nothing, no row is
   * written, and we fail closed by returning null so the caller re-authenticates.
   *
   * Not wrapped into one transaction with the reads above, deliberately: `verifyPassword` is
   * Argon2id, and holding a pool connection across a CPU-bound KDF is what the comment on the first
   * read exists to prevent. Atomicity here is bought with a predicate, not with a longer
   * transaction.
   */
  const promoted = await withTenant(pool, siteId, (client) =>
    client.query<{ user_id: string; name: string; username: string; role: string }>(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     SELECT site_id, admin_user_id, username, name, role, password_hash
       FROM site_bootstrap_admins
      WHERE site_id = $1 AND admin_user_id = $2 AND password_hash = $3::jsonb
     ON CONFLICT (site_id, user_id) DO UPDATE SET
       username = EXCLUDED.username,
       name = EXCLUDED.name,
       role = EXCLUDED.role,
       password_hash = EXCLUDED.password_hash,
       updated_at = now()
     RETURNING user_id, name, username, role`,
      [siteId, row.admin_user_id, JSON.stringify(row.password_hash)],
    ),
  )
  if (promoted.rows.length === 0) return null

  // Report what was PERSISTED, not what was read a moment ago — the two can only agree, but
  // returning the row the database actually holds is what makes that checkable.
  const saved = promoted.rows[0]
  return {
    userId: saved.user_id,
    name: saved.name,
    username: saved.username,
    role: saved.role,
  }
}

/**
 * Why the facility no longer lets this person in — deactivated, past their last day, or unused for
 * longer than the facility allows — or null when it does. A person with no `facility_users` row
 * yet (a bootstrap administrator before promotion) is let in.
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
  if (!account) return null
  if (account.deactivated_at != null) return 'auth.user_deactivated'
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
 * Sites that already have this username (facility user or not-yet-promoted bootstrap admin).
 * Owner connection on purpose: login has no tenant yet, same as `findSiteByInstallationKey` — a
 * named exception in `../../tenancy/rlsScope.ts`. Only site ids leave this function.
 */
async function findSiteIdsForUsername(pool: pg.Pool, username: string): Promise<string[]> {
  const normalized = username.trim().toLowerCase()
  const { rows } = await pool.query<{ site_id: string }>(
    `SELECT site_id FROM facility_users WHERE LOWER(username) = $1
     UNION
     SELECT site_id FROM site_bootstrap_admins WHERE LOWER(username) = $1`,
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
