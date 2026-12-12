/**
 * Platform operator business logic and SQL — the `facility/service.ts` counterpart for
 * cross-tenant provisioning. Routes stay HTTP (auth middleware, rate limits, problem mapping);
 * this module owns site lifecycle and platform login sessions.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type {
  CreateSiteResponse,
  ModuleId,
  PlatformLoginResponse,
  SiteSubscription,
  SiteSummary,
  SiteStatus,
} from '@kenelafia/api-contract'
import {
  CONSULTATION_PRACTICE_FLAGS,
  FIRST_ACCOUNT_ROLE,
  DEFAULT_CURRENCY,
  DEFAULT_SITE_SECURITY,
  hashPassword,
  moduleContextFromConfig,
  parsePasswordHash,
  resolveModuleFlags,
  SELLABLE_MODULE_IDS,
  verifyPasswordConstantTime,
} from '@kenelafia/api-contract'
import type { ProblemCode } from '@kenelafia/api-contract'
import { hashToken, newToken } from '../auth/auth.js'
import { asTenant, isUniqueViolation, withTenant, withTransaction } from '../db/db.js'
import { insertFacilityUserFromBootstrap } from '../facility/service.js'
import { isLoginLocked, recordLoginFailure, recordLoginSuccess } from '../auth/loginLockout.js'
import { countReadyVerificationDocuments } from '../verification/service.js'
import {
  convertLead,
  subscriptionOf,
  SUBSCRIPTION_COLUMNS,
  writeSiteSubscription,
  type SubscriptionRow,
} from '../commercial/service.js'
import { grantSmsCreditOnClient } from '../sms/service.js'
import { sessionExpiry } from './auth.js'
import { writePlatformAudit } from './audit.js'
import { assertPasswordNotBreached } from '../auth/breachedPassword.js'

/** What the facility runs, as the operator's boxes: the resolved flags, without the derived file. */
function entitlementsFromConfig(config: unknown): ModuleId[] {
  const flags = resolveModuleFlags(moduleContextFromConfig(config))
  return SELLABLE_MODULE_IDS.filter((id) => flags[id]).sort()
}

interface SiteSummaryRow extends SubscriptionRow {
  id: string
  name: string
  code_prefix: string
  status: string
  verified_at: Date | null
  created_at: Date
  device_count: string
  bootstrap_activated: boolean
  admin_username: string | null
  config: unknown
}

function cityFromConfig(config: unknown): string {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return ''
  const city = (config as { city?: unknown }).city
  return typeof city === 'string' ? city.trim() : ''
}

function siteSummary(
  row: SiteSummaryRow,
  counters: { verificationDocumentsReady: number; smsBalance: number },
): SiteSummary {
  return {
    siteId: row.id,
    name: row.name,
    codePrefix: row.code_prefix,
    status: row.status as SiteStatus,
    verified: row.verified_at != null,
    verificationDocumentsReady: counters.verificationDocumentsReady,
    createdAt: row.created_at.toISOString(),
    deviceCount: Number(row.device_count),
    bootstrapActivated: row.bootstrap_activated,
    entitlements: entitlementsFromConfig(row.config),
    city: cityFromConfig(row.config),
    adminUsername: row.admin_username,
    subscription: subscriptionOf(row),
    smsBalance: counters.smsBalance,
  }
}

/**
 * A facility's own counters for the console — ready verification documents and message
 * credit — read under its tenant setting, both tables being under forced RLS, in one
 * round trip per facility.
 */
async function siteCounters(
  pool: pg.Pool,
  siteId: string,
): Promise<{ verificationDocumentsReady: number; smsBalance: number }> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{ docs: number; sms: number }>(
      `SELECT (SELECT count(*) FROM site_verification_documents
                WHERE site_id = $1 AND status = 'ready')::int AS docs,
              (SELECT COALESCE(SUM(delta), 0) FROM sms_credit_ledger WHERE site_id = $1)::int AS sms`,
      [siteId],
    ),
  )
  return { verificationDocumentsReady: rows[0]?.docs ?? 0, smsBalance: rows[0]?.sms ?? 0 }
}

/**
 * Every facility, for the platform console. Cross-tenant by definition — the operator manages all
 * of them — so it reads the bootstrap account's activation and identifier as the owner: a named
 * exception in `../rlsScope.ts`. Nothing from inside a facility's record is read here.
 */
export async function fetchSiteSummaries(pool: pg.Pool): Promise<SiteSummary[]> {
  const { rows } = await pool.query<SiteSummaryRow>(
    `SELECT s.id, s.name, s.code_prefix, s.status, s.verified_at, s.created_at, s.config,
            ${SUBSCRIPTION_COLUMNS},
            COUNT(d.id)::text AS device_count,
            (sba.activated_at IS NOT NULL) AS bootstrap_activated,
            sba.username AS admin_username
     FROM sites s
     LEFT JOIN devices d ON d.site_id = s.id
     LEFT JOIN site_bootstrap_admins sba ON sba.site_id = s.id
     WHERE s.status != 'deleted'
     GROUP BY s.id, sba.activated_at, sba.username
     ORDER BY s.created_at DESC`,
  )
  const counters = await Promise.all(rows.map((row) => siteCounters(pool, row.id)))
  return rows.map((row, i) =>
    siteSummary(row, counters[i] ?? { verificationDocumentsReady: 0, smsBalance: 0 }),
  )
}

/**
 * Marks bootstrap admin as activated after first successful device enrollment.
 *
 * As the owner, deliberately: the tenant role holds SELECT only on `site_bootstrap_admins`
 * — a facility session must never write the account the platform provisioned — so
 * this one write is a named exception in `../rlsScope.ts` rather than a wider tenant grant.
 */
export async function markBootstrapActivated(pool: pg.Pool, siteId: string): Promise<void> {
  await pool.query(
    `UPDATE site_bootstrap_admins SET activated_at = now()
     WHERE site_id = $1 AND activated_at IS NULL`,
    [siteId],
  )
}

export type PlatformLoginResult =
  | { ok: true; body: PlatformLoginResponse }
  | { ok: false; code: ProblemCode }
  | {
      ok: false
      code: 'auth.mfa_required' | 'auth.mfa_enrollment_required' | 'auth.mfa_locked'
      mfaTicket?: string
      totpSecret?: string
      otpauthUrl?: string
    }

export async function platformLogin(
  pool: pg.Pool,
  usernameRaw: string,
  password: string,
): Promise<PlatformLoginResult> {
  const username = usernameRaw.trim().toLowerCase()
  // Server-side brute-force lockout: same shared policy as the facility login.
  if (await isLoginLocked(pool, 'platform', '', username)) {
    return { ok: false, code: 'auth.invalid_credentials' }
  }
  const { rows } = await pool.query<{ id: string; username: string; password_hash: unknown }>(
    'SELECT id, username, password_hash FROM platform_operators WHERE LOWER(username) = $1',
    [username],
  )
  const stored = rows.length > 0 ? parsePasswordHash(rows[0].password_hash) : null
  // One password KDF regardless of account existence — an unknown operator must not answer faster
  // than a wrong password. A decoy KDF of equal cost runs when there is no usable stored hash.
  if (!(await verifyPasswordConstantTime(password, stored))) {
    // Unknown operator: do NOT record a failure. A lock row per attacker-chosen username would let
    // an unauthenticated caller grow login_attempts without bound. No oracle — the response is
    // identical to a wrong password, and lockout only protects the real operator account (recorded
    // below).
    if (rows.length > 0) await recordLoginFailure(pool, 'platform', '', username)
    return { ok: false, code: 'auth.invalid_credentials' }
  }

  // Password alone must not mint a cross-tenant session when MFA is required (default) or already
  // enrolled. Clear the password lockout only after the whole proof stood — in completePlatformOperatorMfa,
  // or here when the gate lets the password through.
  const { gatePlatformOperatorMfa } = await import('./mfa.js')
  const gate = await gatePlatformOperatorMfa(pool, rows[0].id)
  if (!gate.ok) return gate

  await recordLoginSuccess(pool, 'platform', '', username)

  const token = newToken()
  const tokenHash = hashToken(token)
  const expiresAt = sessionExpiry()
  await pool.query(
    'INSERT INTO platform_sessions (token_hash, operator_id, expires_at) VALUES ($1, $2, $3)',
    [tokenHash, rows[0].id, expiresAt.toISOString()],
  )
  await pool.query('UPDATE platform_operators SET last_login_at = now() WHERE id = $1', [rows[0].id])

  return {
    ok: true,
    body: {
      token,
      username: rows[0].username,
      expiresAt: expiresAt.toISOString(),
    },
  }
}

/** Invalidate a platform session by bearer token. Idempotent when the row is already gone. */
export async function logoutPlatformSession(pool: pg.Pool, bearerToken: string): Promise<void> {
  await pool.query('DELETE FROM platform_sessions WHERE token_hash = $1', [hashToken(bearerToken)])
}

export interface CreateSiteInput {
  name: string
  codePrefix: string
  bootstrapAdmin: {
    name: string
    username: string
    password: string
    role?: string
  }
  /** IANA zone, validated at the route (`validateCreateSiteRequest`). */
  timeZone: string
  /** ISO 4217, validated there too. Absent: XOF. */
  currency?: string
  moduleFlags?: Partial<Record<ModuleId, boolean>>
  /** The demo request this facility is created from. */
  leadId?: string
  /** Contract terms written with the site (paid pilot). */
  subscription?: SiteSubscription
  /** Initial SMS credit granted with the site. */
  smsCredit?: number
}

export interface PlatformAuditPayload {
  operatorId: string
  detail?: Record<string, unknown>
}

/** Rolls a creation back when its demo request is unknown or already became a facility. */
class LeadNotConvertible extends Error {
  constructor() {
    super('lead not convertible')
    this.name = 'LeadNotConvertible'
  }
}

/** Rolls a creation back when the offer named on the contract no longer exists. */
class PlanMissing extends Error {
  constructor() {
    super('plan not found')
    this.name = 'PlanMissing'
  }
}

export async function createSite(
  pool: pg.Pool,
  operatorId: string,
  input: CreateSiteInput,
  audit?: PlatformAuditPayload,
): Promise<{ ok: true; body: CreateSiteResponse } | { ok: false; code: ProblemCode }> {
  const siteId = randomUUID()
  const adminUserId = randomUUID()
  const installationKey = newToken()
  const enrollTokenHash = hashToken(installationKey)
  const breach = await assertPasswordNotBreached(input.bootstrapAdmin.password)
  if (!breach.ok) return { ok: false, code: breach.code }
  const adminPasswordHash = await hashPassword(input.bootstrapAdmin.password)
  const adminRole = input.bootstrapAdmin.role ?? FIRST_ACCOUNT_ROLE
  const adminUsername = input.bootstrapAdmin.username.trim().toLowerCase()
  const adminName = input.bootstrapAdmin.name.trim()

  /**
   * Username uniqueness is decided by the CONSTRAINT, not by a pre-check: a `SELECT 1 … WHERE
   * LOWER(username) = $1` run before the INSERT would answer a question that can stop being true
   * before the INSERT runs — two operators creating the same admin username concurrently could
   * both read "free". Even inside the transaction, READ COMMITTED would not see an uncommitted
   * sibling. Only the unique index actually serialises this, so the write goes straight to it and
   * its 23505 is translated below instead of being pre-empted.
   */
  const config = {
    timeZone: input.timeZone,
    currency: input.currency ?? DEFAULT_CURRENCY,
    moduleEntitlements: 'explicit' as const,
    moduleFlags: input.moduleFlags ?? { ...CONSULTATION_PRACTICE_FLAGS },
  }

  try {
    await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO sites (id, name, code_prefix, status, enroll_token_hash, provisioned_at, provisioned_by, security_settings, config)
         VALUES ($1, $2, $3, 'active', $4, now(), $5, $6, $7::jsonb)`,
        [
          siteId,
          input.name.trim(),
          input.codePrefix,
          enrollTokenHash,
          operatorId,
          JSON.stringify(DEFAULT_SITE_SECURITY),
          JSON.stringify(config),
        ],
      )
      // The bootstrap account is the platform's to write (the tenant role reads it only), so it
      // goes in as the owner; the facility account it opens is a tenant row, under RLS.
      await client.query(
        `INSERT INTO site_bootstrap_admins (site_id, admin_user_id, name, username, password_hash, role)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [siteId, adminUserId, adminName, adminUsername, JSON.stringify(adminPasswordHash), adminRole],
      )
      await asTenant(client, siteId, (tenant) =>
        insertFacilityUserFromBootstrap(tenant, siteId, {
          userId: adminUserId,
          username: adminUsername,
          name: adminName,
          role: adminRole,
          passwordHash: adminPasswordHash,
        }),
      )
      // Created from a demo request: the request is converted in the same transaction, so a
      // facility never exists without its request marked, nor a request marked without its facility.
      if (input.leadId !== undefined && !(await convertLead(client, input.leadId, siteId))) {
        throw new LeadNotConvertible()
      }
      // Paid pilot: contract dates (and any override of the lead's offer/contact) in the same act.
      if (input.subscription) {
        const written = await writeSiteSubscription(client, siteId, input.subscription, operatorId)
        if (!written.ok) {
          if (written.code === 'plan.not_found') throw new PlanMissing()
          throw new Error(`subscription write refused: ${written.code}`)
        }
      }
      if (input.smsCredit !== undefined && input.smsCredit > 0) {
        await grantSmsCreditOnClient(client, siteId, input.smsCredit, operatorId, 'pilot')
      }
      // Audit INSIDE the same transaction: if the journal insert fails, the site must not exist.
      if (audit) {
        await writePlatformAudit(client, audit.operatorId, 'site.create', siteId, {
          ...(audit.detail ?? {}),
          ...(input.subscription
            ? {
                planId: input.subscription.planId,
                trialEndsOn: input.subscription.trialEndsOn,
                paidUntil: input.subscription.paidUntil,
              }
            : {}),
          ...(input.smsCredit ? { smsCredit: input.smsCredit } : {}),
        })
      }
    })
  } catch (err) {
    if (err instanceof LeadNotConvertible) return { ok: false, code: 'lead.not_found' }
    if (err instanceof PlanMissing) return { ok: false, code: 'plan.not_found' }
    // 001_schema.sql: CREATE UNIQUE INDEX idx_site_bootstrap_username ON site_bootstrap_admins
    // (LOWER(username)). Bootstrap admin usernames are GLOBAL, not scoped by site_id.
    if (isUniqueViolation(err, 'idx_site_bootstrap_username')) {
      return { ok: false, code: 'user.username_taken' }
    }
    throw err
  }

  const sites = await fetchSiteSummaries(pool)
  const created = sites.find((s) => s.siteId === siteId)
  if (!created) return { ok: false, code: 'internal.unexpected_error' }

  return {
    ok: true,
    body: {
      site: created,
      installationKey,
      bootstrapAdmin: {
        userId: adminUserId,
        name: adminName,
        username: adminUsername,
        role: adminRole,
      },
    },
  }
}

/**
 * Replace a facility's modules with the set the operator ticked. Merges into `sites.config` so
 * agenda hours and other fields stay; the facility is explicit from then on.
 */
export async function updateSiteModules(
  pool: pg.Pool,
  siteId: string,
  moduleFlags: Partial<Record<ModuleId, boolean>>,
  audit?: PlatformAuditPayload,
): Promise<{ ok: true; site: SiteSummary | undefined } | { ok: false; code: ProblemCode }> {
  const found = await withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ config: unknown }>(
      `SELECT config FROM sites WHERE id = $1 AND status != 'deleted' FOR UPDATE`,
      [siteId],
    )
    const row = rows[0]
    if (!row) return false
    const prev =
      row.config && typeof row.config === 'object' && !Array.isArray(row.config)
        ? { ...(row.config as Record<string, unknown>) }
        : {}
    const prevFlags =
      prev.moduleFlags && typeof prev.moduleFlags === 'object' && !Array.isArray(prev.moduleFlags)
        ? { ...(prev.moduleFlags as Record<string, unknown>) }
        : {}
    for (const id of SELLABLE_MODULE_IDS) delete prevFlags[id]
    delete prevFlags.patients
    for (const [id, on] of Object.entries(moduleFlags)) {
      if (on === true) prevFlags[id] = true
    }
    const next = { ...prev, moduleEntitlements: 'explicit', moduleFlags: prevFlags }
    await client.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
      siteId,
      JSON.stringify(next),
    ])
    if (audit) {
      await writePlatformAudit(client, audit.operatorId, 'site.modules', siteId, {
        entitlements: Object.keys(moduleFlags).filter((k) => moduleFlags[k as ModuleId] === true),
      })
    }
    return true
  })
  if (!found) return { ok: false, code: 'site.not_found' }
  const sites = await fetchSiteSummaries(pool)
  return { ok: true, site: sites.find((s) => s.siteId === siteId) }
}

export async function updateSiteStatus(
  pool: pg.Pool,
  siteId: string,
  status: 'active' | 'suspended',
  audit?: PlatformAuditPayload,
): Promise<{ ok: true; site: SiteSummary | undefined } | { ok: false; code: ProblemCode }> {
  // The "not found" arm returns rather than rolling back: the guarded UPDATE is the first
  // statement, so when it matches nothing the transaction has written nothing and its COMMIT is
  // indistinguishable from a ROLLBACK. Same shape in `deleteSite` and
  // `regenerateSiteInstallationKey` below.
  const found = await withTransaction(pool, async (client) => {
    const updated = await client.query(
      `UPDATE sites SET status = $2 WHERE id = $1 AND status != 'deleted' RETURNING id`,
      [siteId, status],
    )
    if (updated.rowCount === 0) return false
    if (audit) {
      await writePlatformAudit(
        client,
        audit.operatorId,
        status === 'suspended' ? 'site.suspend' : 'site.activate',
        siteId,
        audit.detail ?? {},
      )
    }
    return true
  })
  if (!found) return { ok: false, code: 'site.not_found' }
  const sites = await fetchSiteSummaries(pool)
  return { ok: true, site: sites.find((s) => s.siteId === siteId) }
}

/** Rename a facility; its code prefix, printed on every record number, never moves. */
export async function renameSite(
  pool: pg.Pool,
  siteId: string,
  name: string,
  audit: PlatformAuditPayload,
): Promise<{ ok: true; site: SiteSummary | undefined } | { ok: false; code: ProblemCode }> {
  const found = await withTransaction(pool, async (client) => {
    const updated = await client.query(
      `UPDATE sites SET name = $2 WHERE id = $1 AND status != 'deleted' RETURNING id`,
      [siteId, name],
    )
    if (updated.rowCount === 0) return false
    await writePlatformAudit(client, audit.operatorId, 'site.rename', siteId, { name })
    return true
  })
  if (!found) return { ok: false, code: 'site.not_found' }
  const sites = await fetchSiteSummaries(pool)
  return { ok: true, site: sites.find((s) => s.siteId === siteId) }
}

/**
 * Operator has checked the facility's documents. Idempotent: a second verify keeps
 * the first timestamp. Distinct from activate/suspend — a suspended site can still
 * be verified so reactivation does not reopen an unchecked door.
 *
 * A first verify requires at least one ready justificatif: the desk
 * must have something to review. A second verify on an already-verified site stays a no-op.
 */
export async function verifySite(
  pool: pg.Pool,
  siteId: string,
  audit?: PlatformAuditPayload,
): Promise<{ ok: true; site: SiteSummary | undefined } | { ok: false; code: ProblemCode }> {
  const existing = await pool.query<{ verified_at: Date | null }>(
    `SELECT verified_at FROM sites WHERE id = $1 AND status != 'deleted'`,
    [siteId],
  )
  if (existing.rowCount === 0) return { ok: false, code: 'site.not_found' }
  const ready = await countReadyVerificationDocuments(pool, siteId)
  if (existing.rows[0].verified_at == null && ready < 1) {
    return { ok: false, code: 'site.verification_documents_required' }
  }

  const found = await withTransaction(pool, async (client) => {
    const updated = await client.query(
      `UPDATE sites
          SET verified_at = COALESCE(verified_at, now())
        WHERE id = $1 AND status != 'deleted'
        RETURNING id`,
      [siteId],
    )
    if (updated.rowCount === 0) return false
    if (audit) {
      await writePlatformAudit(client, audit.operatorId, 'site.verify', siteId, {
        ...(audit.detail ?? {}),
        documentsReady: ready,
      })
    }
    return true
  })
  if (!found) return { ok: false, code: 'site.not_found' }
  const sites = await fetchSiteSummaries(pool)
  return { ok: true, site: sites.find((s) => s.siteId === siteId) }
}

export async function deleteSite(
  pool: pg.Pool,
  siteId: string,
  audit?: PlatformAuditPayload,
): Promise<{ ok: true } | { ok: false; code: ProblemCode }> {
  const found = await withTransaction(pool, async (client) => {
    // `offboarded_at` starts the retention window: the offboarding purge sweep will
    // remove this site's PHI once `now() - offboarded_at` exceeds `SITE_OFFBOARDING_RETENTION_DAYS`.
    // Stamped only on the active→deleted transition (the `status != 'deleted'` guard), so a second
    // DELETE cannot reset the clock and postpone the purge.
    const updated = await client.query(
      `UPDATE sites SET status = 'deleted', offboarded_at = now()
       WHERE id = $1 AND status != 'deleted' RETURNING id`,
      [siteId],
    )
    if (updated.rowCount === 0) return false
    await client.query('DELETE FROM devices WHERE site_id = $1', [siteId])
    if (audit) {
      await writePlatformAudit(client, audit.operatorId, 'site.delete', siteId, audit.detail ?? {})
    }
    return true
  })
  if (!found) return { ok: false, code: 'site.not_found' }
  return { ok: true }
}

/**
 * Rotate the site installation key and journal the action in the SAME transaction.
 * A key that landed without an audit row (or an audit row without a key) is a regulatory hole.
 */
export async function regenerateSiteInstallationKey(
  pool: pg.Pool,
  siteId: string,
  audit: PlatformAuditPayload,
): Promise<{ installationKey: string; serverTime: string } | null> {
  const installationKey = newToken()
  const tokenHash = hashToken(installationKey)
  const rotated = await withTransaction(pool, async (client) => {
    const updated = await client.query(
      `UPDATE sites SET enroll_token_hash = $2, enroll_token_rotated_at = now()
       WHERE id = $1 AND status != 'deleted' RETURNING id`,
      [siteId, tokenHash],
    )
    if (updated.rowCount === 0) return false
    await writePlatformAudit(
      client,
      audit.operatorId,
      'site.regenerate_installation_key',
      siteId,
      audit.detail ?? {},
    )
    return true
  })
  if (!rotated) return null
  return { installationKey, serverTime: new Date().toISOString() }
}
