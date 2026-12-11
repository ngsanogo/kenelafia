import type pg from 'pg'
import type { FacilityMfaUsersResponse, MfaMode, SiteSecuritySettings } from '@kenelafia/api-contract'
import { hasPermission, isAccountIdle, isMfaMode } from '@kenelafia/api-contract'
import { asTenant, withTenant, withTransaction } from '../../db/db.js'
import { recordLoginSuccess } from '../../auth/loginLockout.js'
import { writePlatformAudit } from '../../platform/audit.js'
import { auditMfa } from './audit.js'
import { lockKey, PLATFORM_DEVICE_ID, type Refusal } from './helpers.js'
import { clearSecondFactor } from './trust.js'

export async function listMfaUsers(
  pool: pg.Pool,
  siteId: string,
  security: SiteSecuritySettings,
  nowMs: number = Date.now(),
): Promise<Omit<FacilityMfaUsersResponse, 'serverTime'>> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{
      user_id: string
      username: string
      name: string
      role: string
      mfa_mode: string
      totp_enrolled_at: Date | null
      passkey_count: string
      last_successful_login_at: Date | null
      last_active_at: Date
    }>(
      `SELECT u.user_id, u.username, u.name, u.role, u.mfa_mode, u.totp_enrolled_at,
              u.last_successful_login_at,
              GREATEST(u.last_successful_login_at, u.idle_clock_started_at) AS last_active_at,
              (SELECT count(*)::text FROM facility_webauthn_credentials w
                WHERE w.site_id = u.site_id AND w.user_id = u.user_id) AS passkey_count
         FROM facility_users u
        WHERE u.site_id = $1
        ORDER BY u.username`,
      [siteId],
    ),
  )
  return {
    siteEnabled: security.mfaNewDeviceEnabled,
    siteMandatory: security.mfaMandatory,
    users: rows.map((r) => ({
      userId: r.user_id,
      username: r.username,
      name: r.name,
      mfaMode: isMfaMode(r.mfa_mode) ? r.mfa_mode : 'inherit',
      totpEnrolled: r.totp_enrolled_at != null,
      passkeyEnrolled: Number(r.passkey_count) > 0,
      lastSuccessfulLoginAt: r.last_successful_login_at
        ? r.last_successful_login_at.toISOString()
        : null,
      idle: isAccountIdle(
        { role: r.role, lastActiveMs: r.last_active_at.getTime() },
        security.inactiveAccountDays,
        nowMs,
      ),
    })),
  }
}

/**
 * Set personal MFA mode only — does not clear a secret (`off` exempts; use `resetUserMfa` to lift).
 */
export async function setUserMfaMode(
  pool: pg.Pool,
  input: {
    siteId: string
    actorUserId: string
    deviceId: string
    userId: string
    mode: MfaMode
    /** Facility-wide mandate: no exemptions while it stands. */
    mandatory?: boolean
  },
): Promise<{ ok: true; mfaMode: MfaMode } | Refusal<'user.not_found' | 'security.mfa_site_required'>> {
  if (input.mandatory && input.mode === 'off') {
    return { ok: false, code: 'security.mfa_site_required' }
  }
  const found = await withTenant(pool, input.siteId, async (client) => {
    const updated = await client.query(
      `UPDATE facility_users SET mfa_mode = $3 WHERE site_id = $1 AND user_id = $2`,
      [input.siteId, input.userId, input.mode],
    )
    if (updated.rowCount === 0) return false
    await auditMfa(
      client,
      { siteId: input.siteId, actorUserId: input.actorUserId, deviceId: input.deviceId },
      `mfa.mode-${input.mode}`,
      input.userId,
    )
    return true
  })
  if (!found) return { ok: false, code: 'user.not_found' }
  return { ok: true, mfaMode: input.mode }
}

/**
 * Admin reset of another's second factor. Cannot target self (stolen session must not strip MFA).
 */
export async function resetUserMfa(
  pool: pg.Pool,
  input: { siteId: string; actorUserId: string; deviceId: string; userId: string },
): Promise<{ ok: true } | Refusal<'user.not_found' | 'auth.role_required'>> {
  if (input.actorUserId === input.userId) return { ok: false, code: 'auth.role_required' }
  const found = await withTenant(pool, input.siteId, async (client) => {
    if (!(await clearSecondFactor(client, input.siteId, input.userId))) return false
    await auditMfa(
      client,
      { siteId: input.siteId, actorUserId: input.actorUserId, deviceId: input.deviceId },
      'mfa.reset',
      input.userId,
    )
    return true
  })
  if (!found) return { ok: false, code: 'user.not_found' }
  await recordLoginSuccess(pool, 'facility-mfa', input.siteId, lockKey(input.userId))
  return { ok: true }
}

/**
 * Platform reset of a facility admin's MFA (`user:manage` only). Writes platform + unbound facility
 * journal rows in the same transaction.
 */
export async function resetAdministratorMfaByPlatform(
  pool: pg.Pool,
  input: { siteId: string; username: string; operatorId: string },
): Promise<{ ok: true } | Refusal<'site.not_found' | 'user.not_found' | 'mfa.reset_not_administrator'>> {
  const normalized = input.username.trim().toLowerCase()
  const outcome = await withTransaction(pool, async (client) => {
    const site = await client.query<{ id: string }>(
      `SELECT id FROM sites WHERE id = $1 AND status <> 'deleted'`,
      [input.siteId],
    )
    if (site.rowCount === 0) return 'site.not_found' as const
    // Facility rows under tenant RLS; platform journal below as owner.
    const target = await asTenant(client, input.siteId, async (tenant) => {
      const { rows } = await tenant.query<{ user_id: string; role: string }>(
        `SELECT user_id, role FROM facility_users WHERE site_id = $1 AND LOWER(username) = $2`,
        [input.siteId, normalized],
      )
      const found = rows[0]
      if (!found) return 'user.not_found' as const
      if (!hasPermission(found.role, 'user:manage')) return 'mfa.reset_not_administrator' as const
      await clearSecondFactor(tenant, input.siteId, found.user_id)
      await auditMfa(
        tenant,
        {
          siteId: input.siteId,
          actorUserId: found.user_id,
          deviceId: PLATFORM_DEVICE_ID,
          attested: false,
        },
        'mfa.reset-by-platform',
        found.user_id,
      )
      return found
    })
    if (typeof target === 'string') return target
    await writePlatformAudit(client, input.operatorId, 'site.mfa-reset', input.siteId, {
      userId: target.user_id,
    })
    return { userId: target.user_id }
  })
  if (typeof outcome === 'string') return { ok: false, code: outcome }
  await recordLoginSuccess(pool, 'facility-mfa', input.siteId, lockKey(outcome.userId))
  return { ok: true }
}
