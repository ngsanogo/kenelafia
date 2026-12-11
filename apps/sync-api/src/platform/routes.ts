/**
 * Platform HTTP routes — rate limits, auth middleware, request validation, problem mapping.
 * SQL and site-lifecycle logic live in `./service.js` (the `facility/` pattern).
 *
 * Platform audit rows for create / status / delete / regenerate are written INSIDE the service
 * transaction — never post-commit from a request handler (a site without a journal entry, or a
 * journal entry without a site, is a regulatory hole).
 */
import { Hono } from 'hono'
import type pg from 'pg'
import type { ListSitesResponse, SiteSummary } from '@kenelafia/api-contract'
import {
  hasControlCharacter,
  validateCreateSiteRequest,
  validatePersonMfaCompleteRequest,
  validatePlatformLoginRequest,
  validateSiteName,
  validateSiteStatusUpdate,
  validateUpdateSiteModulesRequest,
} from '@kenelafia/api-contract'
import { problem, validationProblem } from '../runtime/problem.js'
import { clientIpFromRequest, loginRateLimiter } from '../runtime/rateLimit.js'
import { getPlatformAuth, platformAuthMiddleware, requirePlatformFreshAuth } from './auth.js'
import { resetAdministratorMfaByPlatform } from '../mfa/service.js'
import { completePlatformOperatorMfa } from './mfa.js'
import {
  createSite,
  deleteSite,
  fetchSiteSummaries,
  logoutPlatformSession,
  platformLogin,
  regenerateSiteInstallationKey,
  renameSite,
  updateSiteModules,
  updateSiteStatus,
  verifySite,
} from './service.js'
import { mountPlatformVerificationRoutes } from '../verification/routes.js'
import { grantSmsCredit } from '../sms/service.js'
import { mountPlatformCommercialRoutes } from '../commercial/routes.js'
import { collectSystemHealth } from '../health/probes.js'

/** The longest note an operator attaches to a message-credit grant. */
const SMS_CREDIT_NOTE_MAX = 200

export function createPlatformRoutes(pool: pg.Pool): Hono {
  const platform = new Hono()

  platform.post('/login', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const limited = loginRateLimiter.take(`platform-login:${ip}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validatePlatformLoginRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)

    const result = await platformLogin(pool, parsed.value.username, parsed.value.password)
    if (!result.ok) {
      if (
        (result.code === 'auth.mfa_required' || result.code === 'auth.mfa_enrollment_required') &&
        'mfaTicket' in result
      ) {
        return problem(c, result.code, {
          mfaTicket: result.mfaTicket,
          totpSecret: result.totpSecret,
          otpauthUrl: result.otpauthUrl,
        })
      }
      return problem(c, result.code)
    }
    return c.json(result.body)
  })

  platform.post('/mfa/complete', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const limited = loginRateLimiter.take(`platform-mfa:${ip}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validatePersonMfaCompleteRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const completed = await completePlatformOperatorMfa(pool, parsed.value)
    if (!completed.ok) return problem(c, completed.code)
    return c.json(completed.body)
  })

  const authed = new Hono()
  authed.use('*', platformAuthMiddleware(pool))

  /**
   * End the current platform session.
   *
   * Platform operator tokens carry CROSS-TENANT authority (provision / suspend / delete any site)
   * and live up to 8h, so a stolen one must be revocable before it expires rather than wait on
   * `purgeExpiredPlatformSessions`. Deleting the row invalidates the bearer at once. Idempotent: a
   * token already gone still answers 200.
   */
  authed.post('/logout', async (c) => {
    const token = c.req.header('Authorization')?.slice('Bearer '.length) ?? ''
    await logoutPlatformSession(pool, token)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  // The shared server's infrastructure (database, attachment storage, backup freshness, disk). One
  // instance serves every facility, so its health is the operator's concern, not a facility's.
  authed.get('/system-health', async (c) => c.json(await collectSystemHealth(pool)))

  authed.get('/sites', async (c) => {
    const sites = await fetchSiteSummaries(pool)
    const body: ListSitesResponse = { sites, serverTime: new Date().toISOString() }
    return c.json(body)
  })

  authed.post('/sites', async (c) => {
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateCreateSiteRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)

    const auth = getPlatformAuth(c)
    const result = await createSite(pool, auth.operatorId, parsed.value, {
      operatorId: auth.operatorId,
      detail: {
        bootstrapUsername: parsed.value.bootstrapAdmin.username.trim().toLowerCase(),
        entitlements: Object.keys(parsed.value.moduleFlags ?? {}),
        ...(parsed.value.leadId ? { leadId: parsed.value.leadId } : {}),
        ...(parsed.value.subscription
          ? {
              planId: parsed.value.subscription.planId,
              trialEndsOn: parsed.value.subscription.trialEndsOn,
              paidUntil: parsed.value.subscription.paidUntil,
            }
          : {}),
        ...(parsed.value.smsCredit ? { smsCredit: parsed.value.smsCredit } : {}),
      },
    })
    if (!result.ok) return problem(c, result.code)

    return c.json(result.body, 201)
  })

  authed.put('/sites/:siteId/modules', async (c) => {
    const siteId = c.req.param('siteId').trim()
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateUpdateSiteModulesRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const auth = getPlatformAuth(c)
    const result = await updateSiteModules(pool, siteId, parsed.value.moduleFlags, {
      operatorId: auth.operatorId,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json({ site: result.site, serverTime: new Date().toISOString() })
  })

  /**
   * Rename a facility and/or change its status. A body naming `name` renames; one
   * without, or naming `status` too, sets the status. The code prefix is printed on every record
   * number the facility ever issued, so it never moves: a body naming it is refused.
   */
  authed.patch('/sites/:siteId', async (c) => {
    const siteId = c.req.param('siteId').trim()
    const raw: unknown = await c.req.json().catch(() => undefined)
    const body =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
    if (Object.hasOwn(body, 'codePrefix')) {
      return validationProblem(c, [{ field: 'codePrefix', code: 'validation.unknown_value' }])
    }
    const renaming = Object.hasOwn(body, 'name')
    const name = renaming ? validateSiteName(body.name) : null
    if (name && !name.ok) return validationProblem(c, name.errors)
    // Status parsing goes through the contract SSOT. The route keeps its own
    // `site.invalid_status` problem so the response is byte-for-byte what it was.
    const status = !renaming || Object.hasOwn(body, 'status') ? validateSiteStatusUpdate(raw) : null
    if (status && !status.ok) return problem(c, 'site.invalid_status')

    const audit = { operatorId: getPlatformAuth(c).operatorId }
    let site: SiteSummary | undefined
    if (name?.ok) {
      const renamed = await renameSite(pool, siteId, name.value, audit)
      if (!renamed.ok) return problem(c, renamed.code)
      site = renamed.site
    }
    if (status?.ok) {
      const result = await updateSiteStatus(pool, siteId, status.value.status, audit)
      if (!result.ok) return problem(c, result.code)
      site = result.site
    }
    return c.json({ site, serverTime: new Date().toISOString() })
  })

  // Message credit for a facility: the operator sells it, the facility spends it. The
  // optional note (a payment reference) goes to the platform journal, not to the facility's ledger.
  authed.post('/sites/:siteId/sms-credits', async (c) => {
    const siteId = c.req.param('siteId').trim()
    const raw: unknown = await c.req.json().catch(() => undefined)
    const body = raw && typeof raw === 'object' ? (raw as { amount?: unknown; note?: unknown }) : {}
    const amount = body.amount
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > 100_000) {
      return validationProblem(c, [{ field: 'amount', code: 'validation.invalid_format' }])
    }
    const note = body.note === undefined ? '' : body.note
    if (
      typeof note !== 'string' ||
      note.trim().length > SMS_CREDIT_NOTE_MAX ||
      hasControlCharacter(note)
    ) {
      return validationProblem(c, [{ field: 'note', code: 'validation.invalid_format' }])
    }
    const result = await grantSmsCredit(pool, siteId, amount, getPlatformAuth(c).operatorId, note.trim())
    if (!result.ok) return problem(c, result.code)
    return c.json({ balance: result.balance })
  })

  authed.post('/sites/:siteId/verify', async (c) => {
    const siteId = c.req.param('siteId').trim()
    const auth = getPlatformAuth(c)
    const result = await verifySite(pool, siteId, { operatorId: auth.operatorId })
    if (!result.ok) return problem(c, result.code)
    return c.json({ site: result.site, serverTime: new Date().toISOString() })
  })

  authed.post('/sites/:siteId/regenerate-installation-key', async (c) => {
    const stepUp = requirePlatformFreshAuth(c)
    if (stepUp) return stepUp
    const siteId = c.req.param('siteId').trim()
    const auth = getPlatformAuth(c)
    const body = await regenerateSiteInstallationKey(pool, siteId, { operatorId: auth.operatorId })
    if (!body) return problem(c, 'site.not_found')
    return c.json(body)
  })

  /**
   * Reset the authenticator of one facility administrator who can no longer sign in:
   * the practice whose only administrator lost the phone has no other way back. Administrators
   * only — anyone else is reset by their own administrator. Both journals record it.
   */
  authed.post('/sites/:siteId/mfa-reset', async (c) => {
    const stepUp = requirePlatformFreshAuth(c)
    if (stepUp) return stepUp
    const siteId = c.req.param('siteId').trim()
    const raw: unknown = await c.req.json().catch(() => undefined)
    const username =
      typeof raw === 'object' && raw !== null && 'username' in raw && typeof raw.username === 'string'
        ? raw.username.trim()
        : ''
    if (!username) return validationProblem(c, [{ field: 'username', code: 'validation.required' }])
    if (username.length > 64) {
      return validationProblem(c, [{ field: 'username', code: 'validation.max_length' }])
    }
    const auth = getPlatformAuth(c)
    const result = await resetAdministratorMfaByPlatform(pool, {
      siteId,
      username,
      operatorId: auth.operatorId,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  authed.delete('/sites/:siteId', async (c) => {
    const stepUp = requirePlatformFreshAuth(c)
    if (stepUp) return stepUp
    const siteId = c.req.param('siteId').trim()
    const auth = getPlatformAuth(c)

    const result = await deleteSite(pool, siteId, { operatorId: auth.operatorId })
    if (!result.ok) return problem(c, result.code)

    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  mountPlatformVerificationRoutes(authed, pool)
  mountPlatformCommercialRoutes(authed, pool)

  platform.route('/', authed)
  return platform
}
