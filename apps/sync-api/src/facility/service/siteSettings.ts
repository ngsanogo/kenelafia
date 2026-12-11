import type pg from 'pg'
import type { RegenerateInstallationKeyResponse, SiteSecuritySettings } from '@kenelafia/api-contract'
import {
  InvalidSiteSecurityError,
  parseSiteConfig,
  parseSiteSecuritySettings,
} from '@kenelafia/api-contract'
import type { FacilitySiteConfigPatch, SiteConfig } from '@kenelafia/api-contract'
import { hashToken, newToken } from '../../auth/auth.js'
import { withTransaction } from '../../db/db.js'

export async function regenerateInstallationKey(
  pool: pg.Pool,
  siteId: string,
): Promise<RegenerateInstallationKeyResponse | null> {
  const installationKey = newToken()
  const tokenHash = hashToken(installationKey)
  const updated = await pool.query(
    `UPDATE sites SET enroll_token_hash = $2, enroll_token_rotated_at = now()
     WHERE id = $1 AND status != 'deleted' RETURNING id`,
    [siteId, tokenHash],
  )
  if (updated.rowCount === 0) return null
  return { installationKey, serverTime: new Date().toISOString() }
}

export async function updateSiteSecurity(
  pool: pg.Pool,
  siteId: string,
  patch: Partial<SiteSecuritySettings>,
): Promise<{ ok: true; security: SiteSecuritySettings } | { ok: false; code: 'site.not_found' }> {
  const { rows } = await pool.query<{ security_settings: unknown }>(
    'SELECT security_settings FROM sites WHERE id = $1 AND status != $2',
    [siteId, 'deleted'],
  )
  if (rows.length === 0) return { ok: false, code: 'site.not_found' }
  let current: SiteSecuritySettings
  try {
    current = parseSiteSecuritySettings(rows[0].security_settings)
  } catch (err) {
    if (err instanceof InvalidSiteSecurityError) return { ok: false, code: 'site.not_found' }
    throw err
  }
  // Defence-in-depth: coerce on TYPE, not just nullishness. The route validates the body
  // (validateSiteSecurityPatch), but `??` would still let a non-boolean from any other caller reach
  // the stored column and corrupt it; `typeof === 'boolean'` keeps the current value instead.
  const next: SiteSecuritySettings = {
    recoveryKeyEnabled:
      typeof patch.recoveryKeyEnabled === 'boolean'
        ? patch.recoveryKeyEnabled
        : current.recoveryKeyEnabled,
    mfaNewDeviceEnabled:
      typeof patch.mfaNewDeviceEnabled === 'boolean'
        ? patch.mfaNewDeviceEnabled
        : current.mfaNewDeviceEnabled,
    mfaMandatory: typeof patch.mfaMandatory === 'boolean' ? patch.mfaMandatory : current.mfaMandatory,
    inactiveAccountDays:
      typeof patch.inactiveAccountDays === 'number' && Number.isInteger(patch.inactiveAccountDays)
        ? patch.inactiveAccountDays
        : current.inactiveAccountDays,
  }
  // A mandate implies the facility-wide check. And while it stands the check cannot be switched
  // off underneath it: the mandate has to be lifted first, on purpose.
  if (next.mfaMandatory) next.mfaNewDeviceEnabled = true
  await pool.query('UPDATE sites SET security_settings = $2 WHERE id = $1', [
    siteId,
    JSON.stringify(next),
  ])
  return { ok: true, security: next }
}

/**
 * Merge a validated site-config patch into the `sites.config` column.
 * The patch is already shape-validated at the route (`validateSiteConfigPatch`); merge is
 * per-field over the stored blob, so a patch touching only `moduleFlags` leaves `cpnSchedule`
 * untouched. Returns the merged config for the response.
 *
 * `config` is stored VERBATIM (the server makes no decision on it), so it is written as one JSONB
 * value; the read path (`parseSiteConfig`) is the defense-in-depth whitelist.
 */
export async function updateSiteConfig(
  pool: pg.Pool,
  siteId: string,
  patch: FacilitySiteConfigPatch,
): Promise<{ ok: true; config: SiteConfig } | { ok: false; code: 'site.not_found' }> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ config: unknown }>(
      "SELECT config FROM sites WHERE id = $1 AND status != 'deleted' FOR UPDATE",
      [siteId],
    )
    if (rows.length === 0) return { ok: false, code: 'site.not_found' as const }
    const current = parseSiteConfig(rows[0].config)
    // Per-field merge: only the keys the patch names change; absent keys keep their stored value.
    // `null` on latitude/longitude clears a published map point.
    const nextConfig: SiteConfig = { ...current }
    for (const [key, value] of Object.entries(patch)) {
      if ((key === 'latitude' || key === 'longitude') && value === null) {
        delete nextConfig[key]
        continue
      }
      ;(nextConfig as Record<string, unknown>)[key] = value
    }
    await client.query('UPDATE sites SET config = $2 WHERE id = $1', [
      siteId,
      JSON.stringify(nextConfig),
    ])
    return { ok: true as const, config: nextConfig }
  })
}

/**
 * Reads the site's security posture, PARSED through the same validator every other reader uses
 * (`parseSiteSecuritySettings`) rather than served raw from JSONB. A corrupt row is reported as
 * `site.security_corrupt`, never handed to a workstation as if it were valid config — the exact
 * fail-closed contract `siteInfoOrCorrupt` already applies on the other read paths.
 */
export async function readSiteSecurity(
  pool: pg.Pool,
  siteId: string,
): Promise<
  | { ok: true; security: SiteSecuritySettings }
  | { ok: false; code: 'site.not_found' | 'site.security_corrupt' }
> {
  const { rows } = await pool.query<{ security_settings: unknown }>(
    'SELECT security_settings FROM sites WHERE id = $1',
    [siteId],
  )
  if (rows.length === 0) return { ok: false, code: 'site.not_found' }
  try {
    return { ok: true, security: parseSiteSecuritySettings(rows[0].security_settings) }
  } catch (err) {
    if (err instanceof InvalidSiteSecurityError) return { ok: false, code: 'site.security_corrupt' }
    throw err
  }
}
