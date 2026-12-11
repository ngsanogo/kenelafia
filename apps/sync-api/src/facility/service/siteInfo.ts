import type pg from 'pg'
import type { FacilitySiteInfo } from '@kenelafia/api-contract'
import {
  InvalidSiteSecurityError,
  parseSiteConfig,
  parseSiteSecuritySettings,
} from '@kenelafia/api-contract'
import { hashToken, verifyTokenHash } from '../../auth/auth.js'
import type { ProblemCode } from '@kenelafia/api-contract'

function siteInfo(row: {
  id: string
  name: string
  code_prefix: string
  verified_at: Date | null
  security_settings: unknown
  config: unknown
}): FacilitySiteInfo {
  return {
    siteId: row.id,
    name: row.name,
    codePrefix: row.code_prefix,
    verified: row.verified_at != null,
    security: parseSiteSecuritySettings(row.security_settings),
    config: parseSiteConfig(row.config),
  }
}

export function siteInfoOrCorrupt(row: {
  id: string
  name: string
  code_prefix: string
  verified_at: Date | null
  security_settings: unknown
  config: unknown
}): { ok: true; site: FacilitySiteInfo } | { ok: false; code: ProblemCode } {
  try {
    return { ok: true, site: siteInfo(row) }
  } catch (err) {
    if (err instanceof InvalidSiteSecurityError) return { ok: false, code: 'site.security_corrupt' }
    throw err
  }
}

export async function findSiteByInstallationKey(
  pool: pg.Pool,
  installationKey: string,
): Promise<{
  id: string
  name: string
  code_prefix: string
  status: string
  verified_at: Date | null
  security_settings: unknown
  config: unknown
  enroll_token_hash: string | null
} | null> {
  const { rows } = await pool.query<{
    id: string
    name: string
    code_prefix: string
    status: string
    verified_at: Date | null
    security_settings: unknown
    config: unknown
    enroll_token_hash: string | null
  }>(
    // Indexed equality lookup, not a full-table scan hashing every row.
    // `enroll_token_hash` is a DETERMINISTIC HMAC of the key (`hashToken`), so the value we seek is
    // computable — no need to load every site and `verifyTokenHash` each in turn (O(sites) per join).
    // The constant-time `verifyTokenHash` re-check stays as belt-and-braces on the single match.
    `SELECT id, name, code_prefix, status, verified_at, security_settings, config, enroll_token_hash
     FROM sites WHERE enroll_token_hash = $1 AND status != 'deleted'`,
    [hashToken(installationKey)],
  )
  for (const row of rows) {
    if (row.enroll_token_hash && verifyTokenHash(installationKey, row.enroll_token_hash)) {
      return row
    }
  }
  return null
}

/** The site row a login needs, or the refusal its status earns. */
export async function loadLoginSiteRow(
  pool: pg.Pool,
  siteId: string,
): Promise<{ ok: true; siteRow: LoginSiteRow } | { ok: false; code: ProblemCode }> {
  const { rows } = await pool.query<LoginSiteRow & { status: string }>(
    `SELECT id, name, code_prefix, status, verified_at, security_settings, config
     FROM sites WHERE id = $1`,
    [siteId],
  )
  const siteRow = rows[0]
  if (!siteRow || siteRow.status === 'deleted') return { ok: false, code: 'site.not_found' }
  if (siteRow.status === 'suspended') return { ok: false, code: 'site.suspended' }
  return { ok: true, siteRow }
}

export interface LoginSiteRow {
  id: string
  name: string
  code_prefix: string
  verified_at: Date | null
  security_settings: unknown
  config: unknown
}
