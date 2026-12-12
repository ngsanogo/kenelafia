/**
 * Account door: register, home, own chart, grants. No device token; no chart bytes on the way in.
 */
import { readOwnAppointments } from './appointments.js'
import { createProfile, deleteProfile, listProfiles, updateProfile } from './profiles.js'
import { Hono, type Context } from 'hono'
import type pg from 'pg'
import {
  isChartGrantDuration,
  MAX_DEVICE_LABEL_LENGTH,
  MFA_TOKEN_MAX_LENGTH,
  validatePersonMfaCodeRequest,
  validatePersonMfaCompleteRequest,
  validatePersonMfaSetupRequest,
  isUuidV4,
  parseAccountProfile,
} from '@kenelafia/api-contract'
import { problem, validationProblem } from '../runtime/problem.js'
import {
  clientIpFromRequest,
  ecosystemLoginRateLimiter,
  ecosystemReadRateLimiter,
  ecosystemWriteRateLimiter,
} from '../runtime/rateLimit.js'
import { isSubjectRequestKind } from '@kenelafia/api-contract'
import {
  confirmWorkplace,
  enterEstablishment,
  grantChartAccess,
  homeForPersonId,
  leaveWorkplace,
  loginPerson,
  logoutPerson,
  proveAccountPassword,
  readAccount,
  readOwnChart,
  registerPerson,
  resolveChartAccessRequest,
  revokeChartAccess,
  unlinkRecord,
} from './service.js'
import {
  completePersonMfa,
  confirmPersonMfaSetup,
  disablePersonMfa,
  readPersonMfaStatus,
  startPersonMfaSetup,
} from './mfa.js'
import { requireEcosystemSession } from './session.js'
import {
  deleteEcosystemAccount,
  listPersonSubjectRequests,
  openPersonSubjectRequest,
} from '../rights/service.js'

import { BODY_REQUIRED, isPlainObject, requiredFields } from '../runtime/body.js'

export function createEcosystemRoutes(pool: pg.Pool): Hono {
  const ecosystem = new Hono()

  ecosystem.post('/register', async (c) => {
    const limited = ecosystemWriteRateLimiter.take(
      `ecosystem-register:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const login = typeof raw.login === 'string' ? raw.login : ''
    const password = typeof raw.password === 'string' ? raw.password : ''
    const displayName = typeof raw.displayName === 'string' ? raw.displayName : ''
    const missing = requiredFields({ login, password, displayName })
    if (missing.length > 0) return validationProblem(c, missing)
    const result = await registerPerson(pool, { login, password, displayName })
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body, 201)
  })

  ecosystem.post('/login', async (c) => {
    const limited = ecosystemLoginRateLimiter.take(
      `ecosystem-login:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const login = typeof raw.login === 'string' ? raw.login : ''
    const password = typeof raw.password === 'string' ? raw.password : ''
    const missing = requiredFields({ login, password })
    if (missing.length > 0) return validationProblem(c, missing)
    const result = await loginPerson(pool, { login, password })
    if (!result.ok) {
      if (result.code === 'auth.mfa_required' && 'mfaTicket' in result) {
        return problem(c, result.code, { mfaTicket: result.mfaTicket })
      }
      return problem(c, result.code)
    }
    return c.json(result.body)
  })

  ecosystem.post('/logout', async (c) => {
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    await logoutPerson(pool, claims.sub)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  ecosystem.post('/mfa/complete', async (c) => {
    const limited = ecosystemLoginRateLimiter.take(
      `ecosystem-mfa:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validatePersonMfaCompleteRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const completed = await completePersonMfa(pool, parsed.value)
    if (!completed.ok) return problem(c, completed.code)
    const home = await homeForPersonId(pool, completed.personId)
    if (!home.ok) return problem(c, home.code)
    return c.json(home.body)
  })

  ecosystem.get('/mfa', async (c) => {
    const limited = ecosystemReadRateLimiter.take(
      `ecosystem-mfa-status:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const result = await readPersonMfaStatus(pool, claims.sub)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  // Self-service TOTP checks share the login limiter; per-person budget is `ecosystem-mfa` (mfa.ts).
  const mfaSelfServiceLimited = (c: Context): Response | null => {
    const limited = ecosystemLoginRateLimiter.take(
      `ecosystem-mfa-self:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (limited.allowed) return null
    c.header('Retry-After', String(limited.retryAfterSec))
    return problem(c, 'rate.limited')
  }

  ecosystem.post('/mfa/setup', async (c) => {
    const limited = mfaSelfServiceLimited(c)
    if (limited) return limited
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validatePersonMfaSetupRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await startPersonMfaSetup(pool, claims.sub, parsed.value.currentCode)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  ecosystem.post('/mfa/confirm', async (c) => {
    const limited = mfaSelfServiceLimited(c)
    if (limited) return limited
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validatePersonMfaCodeRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await confirmPersonMfaSetup(pool, claims.sub, parsed.value.code)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  ecosystem.post('/mfa/disable', async (c) => {
    const limited = mfaSelfServiceLimited(c)
    if (limited) return limited
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validatePersonMfaCodeRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await disablePersonMfa(pool, claims.sub, parsed.value.code)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  ecosystem.get('/me', async (c) => {
    const limited = ecosystemReadRateLimiter.take(
      `ecosystem-me:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const result = await readAccount(pool, claims.sub)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  ecosystem.get('/chart', async (c) => {
    const limited = ecosystemReadRateLimiter.take(
      `ecosystem-chart:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const result = await readOwnChart(pool, claims.sub)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  ecosystem.get('/appointments', async (c) => {
    const limited = ecosystemReadRateLimiter.take(
      `ecosystem-appointments:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    return c.json({ appointments: await readOwnAppointments(pool, claims.sub) })
  })

  ecosystem.get('/profiles', async (c) => {
    const limited = ecosystemReadRateLimiter.take(
      `ecosystem-profiles:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    return c.json({ profiles: await listProfiles(pool, claims.sub) })
  })

  ecosystem.post('/profiles', async (c) => {
    const limited = ecosystemWriteRateLimiter.take(
      `ecosystem-profile:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const input = parseAccountProfile(await c.req.json().catch(() => undefined))
    if (!input.ok)
      return validationProblem(c, [{ field: input.field, code: 'validation.invalid_format' }])
    const result = await createProfile(pool, claims.sub, input.value)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.profile, 201)
  })

  ecosystem.put('/profiles/:profileId', async (c) => {
    const limited = ecosystemWriteRateLimiter.take(
      `ecosystem-profile:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const profileId = c.req.param('profileId')
    if (!isUuidV4(profileId)) {
      return validationProblem(c, [{ field: 'profileId', code: 'validation.invalid_uuid_v4' }])
    }
    const input = parseAccountProfile(await c.req.json().catch(() => undefined))
    if (!input.ok)
      return validationProblem(c, [{ field: input.field, code: 'validation.invalid_format' }])
    const result = await updateProfile(pool, claims.sub, profileId, input.value)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.profile)
  })

  ecosystem.delete('/profiles/:profileId', async (c) => {
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const profileId = c.req.param('profileId')
    if (!isUuidV4(profileId)) {
      return validationProblem(c, [{ field: 'profileId', code: 'validation.invalid_uuid_v4' }])
    }
    const result = await deleteProfile(pool, claims.sub, profileId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  ecosystem.post('/grants', async (c) => {
    const limited = ecosystemWriteRateLimiter.take(
      `ecosystem-grant:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const granteeLogin = typeof raw.granteeLogin === 'string' ? raw.granteeLogin : ''
    const sourceSiteId = typeof raw.sourceSiteId === 'string' ? raw.sourceSiteId : ''
    const missing = requiredFields({ granteeLogin, sourceSiteId })
    if (missing.length > 0) return validationProblem(c, missing)
    const durationRaw = raw.duration
    if (durationRaw !== undefined && !isChartGrantDuration(durationRaw)) {
      return validationProblem(c, [{ field: 'duration', code: 'validation.invalid_format' }])
    }
    const result = await grantChartAccess(pool, claims.sub, {
      granteeLogin,
      sourceSiteId,
      ...(isChartGrantDuration(durationRaw) ? { duration: durationRaw } : {}),
    })
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body, 201)
  })

  ecosystem.delete('/grants/:grantId', async (c) => {
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const grantId = c.req.param('grantId').trim()
    if (!isUuidV4(grantId))
      return validationProblem(c, [{ field: 'grantId', code: 'validation.invalid_uuid_v4' }])
    const result = await revokeChartAccess(pool, claims.sub, grantId)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  // Enter enrols a workstation and re-proves the password — paced like login.
  ecosystem.post('/enter', async (c) => {
    const limited = ecosystemLoginRateLimiter.take(
      `ecosystem-enter:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const siteId = typeof raw.siteId === 'string' ? raw.siteId.trim() : ''
    const password = typeof raw.password === 'string' ? raw.password : ''
    const deviceId = typeof raw.deviceId === 'string' ? raw.deviceId.trim() : ''
    const deviceLabel = typeof raw.deviceLabel === 'string' ? raw.deviceLabel.trim() : undefined
    const mfaTrustToken = typeof raw.mfaTrustToken === 'string' ? raw.mfaTrustToken : undefined
    const missing = requiredFields({ siteId, password, deviceId })
    if (missing.length > 0) return validationProblem(c, missing)
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(siteId)) {
      return validationProblem(c, [{ field: 'siteId', code: 'validation.invalid_format' }])
    }
    if (!isUuidV4(deviceId)) {
      return validationProblem(c, [{ field: 'deviceId', code: 'validation.invalid_uuid_v4' }])
    }
    // Same bound as `/facility/login` — label lands on `devices.label`.
    if (deviceLabel !== undefined && deviceLabel.length > MAX_DEVICE_LABEL_LENGTH) {
      return validationProblem(c, [{ field: 'deviceLabel', code: 'validation.max_length' }])
    }
    if (mfaTrustToken !== undefined && mfaTrustToken.length > MFA_TOKEN_MAX_LENGTH) {
      return validationProblem(c, [{ field: 'mfaTrustToken', code: 'validation.max_length' }])
    }
    const result = await enterEstablishment(pool, claims.sub, {
      siteId,
      password,
      deviceId,
      deviceLabel,
      mfaTrustToken,
    })
    // MFA owed here finishes on `/facility/mfa/complete`, like facility login.
    if (!result.ok) {
      return problem(c, result.code, {
        mfaTicket: 'mfaTicket' in result ? result.mfaTicket : undefined,
        otpauthUrl: 'otpauthUrl' in result ? result.otpauthUrl : undefined,
        totpSecret: 'totpSecret' in result ? result.totpSecret : undefined,
        webauthnAvailable: 'webauthnAvailable' in result ? result.webauthnAvailable : undefined,
      })
    }
    return c.json(result.body)
  })

  // A workplace opens only on its holder's word, with the password — paced like login.
  ecosystem.post('/memberships/:siteId/confirm', async (c) => {
    const limited = ecosystemLoginRateLimiter.take(
      `ecosystem-confirm-workplace:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const siteId = c.req.param('siteId').trim()
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(siteId)) {
      return validationProblem(c, [{ field: 'siteId', code: 'validation.invalid_format' }])
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    const password = isPlainObject(raw) && typeof raw.password === 'string' ? raw.password : ''
    if (!password) return validationProblem(c, [{ field: 'password', code: 'validation.required' }])
    const result = await confirmWorkplace(pool, claims.sub, { siteId, password })
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  // Declines a workplace that waits, or leaves a confirmed one.
  ecosystem.delete('/memberships/:siteId', async (c) => {
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const siteId = c.req.param('siteId').trim()
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(siteId)) {
      return validationProblem(c, [{ field: 'siteId', code: 'validation.invalid_format' }])
    }
    const result = await leaveWorkplace(pool, claims.sub, siteId)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  // Empty `sourceSiteIds` declines the clinician's ask.
  ecosystem.post('/access-requests/:requestId', async (c) => {
    const limited = ecosystemWriteRateLimiter.take(
      `ecosystem-access-request:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const requestId = c.req.param('requestId').trim()
    if (!isUuidV4(requestId)) {
      return validationProblem(c, [{ field: 'requestId', code: 'validation.invalid_uuid_v4' }])
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw) || !Array.isArray(raw.sourceSiteIds)) {
      return validationProblem(c, [{ field: 'sourceSiteIds', code: 'validation.invalid_type' }])
    }
    const sourceSiteIds = raw.sourceSiteIds.filter(
      (value): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value),
    )
    if (sourceSiteIds.length !== raw.sourceSiteIds.length) {
      return validationProblem(c, [{ field: 'sourceSiteIds', code: 'validation.invalid_format' }])
    }
    const durationRaw = raw.duration
    if (durationRaw !== undefined && !isChartGrantDuration(durationRaw)) {
      return validationProblem(c, [{ field: 'duration', code: 'validation.invalid_format' }])
    }
    const result = await resolveChartAccessRequest(pool, claims.sub, requestId, {
      sourceSiteIds,
      ...(isChartGrantDuration(durationRaw) ? { duration: durationRaw } : {}),
    })
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  ecosystem.delete('/records/:siteId', async (c) => {
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const siteId = c.req.param('siteId').trim()
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(siteId)) {
      return validationProblem(c, [{ field: 'siteId', code: 'validation.invalid_format' }])
    }
    const result = await unlinkRecord(pool, claims.sub, siteId)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  // Data-subject requests (copy/erasure/account deletion) filed with a holding establishment.
  ecosystem.get('/requests', async (c) => {
    const limited = ecosystemReadRateLimiter.take(
      `ecosystem-requests:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const account = await readAccount(pool, claims.sub)
    if (!account.ok) return problem(c, account.code)
    const requests = await listPersonSubjectRequests(pool, claims.sub)
    return c.json({ requests })
  })

  ecosystem.post('/requests', async (c) => {
    const limited = ecosystemWriteRateLimiter.take(
      `ecosystem-request:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const siteId = typeof raw.siteId === 'string' ? raw.siteId.trim() : ''
    if (!isSubjectRequestKind(raw.kind)) {
      return validationProblem(c, [{ field: 'kind', code: 'validation.unknown_value' }])
    }
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(siteId)) {
      return validationProblem(c, [{ field: 'siteId', code: 'validation.invalid_format' }])
    }
    // Stale session after account deletion must not file in its name.
    const account = await readAccount(pool, claims.sub)
    if (!account.ok) return problem(c, account.code)
    const opened = await openPersonSubjectRequest(pool, claims.sub, siteId, raw.kind)
    if (!opened.ok) return problem(c, opened.code)
    return c.json({ created: opened.created, request: opened.request }, opened.created ? 201 : 200)
  })

  // Final: re-prove password so an 8h session token alone cannot delete the account.
  ecosystem.delete('/me', async (c) => {
    const limited = ecosystemLoginRateLimiter.take(
      `ecosystem-delete:${clientIpFromRequest(c.req.raw.headers)}`,
    )
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const claims = await requireEcosystemSession(c, pool)
    if (claims instanceof Response) return claims
    const raw: unknown = await c.req.json().catch(() => undefined)
    const password = isPlainObject(raw) && typeof raw.password === 'string' ? raw.password : ''
    if (!password) return validationProblem(c, [{ field: 'password', code: 'validation.required' }])
    const proven = await proveAccountPassword(pool, claims.sub, password)
    if (!proven.ok) return problem(c, proven.code)
    const deleted = await deleteEcosystemAccount(pool, claims.sub)
    if (!deleted.deleted) return problem(c, 'ecosystem.session_invalid')
    return c.body(null, 204)
  })

  return ecosystem
}
