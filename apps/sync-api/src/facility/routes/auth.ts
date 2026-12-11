import { Hono } from 'hono'
import type pg from 'pg'
import { isUuidV4, MAX_DEVICE_LABEL_LENGTH } from '@kenelafia/api-contract'
import { facilityJoin, facilityLogin, completeFacilityMfa } from '../service.js'
import { problem, validationProblem } from '../../runtime/problem.js'
import { clientIpFromRequest, loginRateLimiter, joinRateLimiter } from '../../runtime/rateLimit.js'
import { MAX_MFA_TOKEN_LENGTH, findOpenChallenge } from '../../mfa/service.js'
import { beginWebAuthnAuthentication } from '../../mfa/webauthn.js'
import { BODY_REQUIRED, codeField, isPlainObject, requiredFields } from '../../runtime/body.js'

export function createFacilityAuthRoutes(pool: pg.Pool): Hono {
  const facility = new Hono()

  facility.post('/join', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const limited = joinRateLimiter.take(`facility-join:${ip}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    const installationKey =
      isPlainObject(raw) && typeof raw.installationKey === 'string' ? raw.installationKey : ''
    const result = await facilityJoin(pool, installationKey)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  facility.post('/login', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const limited = loginRateLimiter.take(`facility-login:${ip}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const siteId = typeof raw.siteId === 'string' ? raw.siteId.trim() : undefined
    const username = typeof raw.username === 'string' ? raw.username : ''
    const password = typeof raw.password === 'string' ? raw.password : ''
    const deviceId = typeof raw.deviceId === 'string' ? raw.deviceId.trim() : ''
    const deviceLabel = typeof raw.deviceLabel === 'string' ? raw.deviceLabel : undefined
    const installationKey = typeof raw.installationKey === 'string' ? raw.installationKey : undefined
    const mfaTrustToken = typeof raw.mfaTrustToken === 'string' ? raw.mfaTrustToken : undefined
    // Every missing field at once: a login form should not make the user
    // discover its requirements one round-trip at a time. (RFC 9457 §3.1)
    const missing = requiredFields({ username, password, deviceId })
    if (missing.length > 0) return validationProblem(c, missing)
    if (!isUuidV4(deviceId)) {
      return validationProblem(c, [{ field: 'deviceId', code: 'validation.invalid_uuid_v4' }])
    }
    // Same bound as enrol: a login may register/relabel the device, so its label reaches
    // `devices.device_label` here too and must not be an unbounded write channel.
    if (deviceLabel !== undefined && deviceLabel.length > MAX_DEVICE_LABEL_LENGTH) {
      return validationProblem(c, [{ field: 'deviceLabel', code: 'validation.max_length' }])
    }
    if (mfaTrustToken !== undefined && mfaTrustToken.length > MAX_MFA_TOKEN_LENGTH) {
      return validationProblem(c, [{ field: 'mfaTrustToken', code: 'validation.max_length' }])
    }

    const result = await facilityLogin(pool, {
      siteId,
      username,
      password,
      deviceId,
      deviceLabel,
      installationKey,
      mfaTrustToken,
    })
    if (!result.ok) {
      return problem(c, result.code, {
        mfaTicket: result.mfaTicket,
        otpauthUrl: result.otpauthUrl,
        totpSecret: result.totpSecret,
        webauthnAvailable: result.webauthnAvailable,
      })
    }
    return c.json(result.body)
  })

  /**
   * Second step of a challenged sign-in, for both doors (facility password, account entering).
   * Paced per IP like the login; the attempt budget itself is per ticket and per person, in
   * `mfa/service.ts` — an IP limit alone does not stop a patient attacker.
   * Exactly one of `code` (TOTP) or `webauthn` (passkey assertion) must be present.
   */
  facility.post('/mfa/complete', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const limited = loginRateLimiter.take(`facility-mfa:${ip}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const ticket = typeof raw.ticket === 'string' ? raw.ticket : ''
    const code = codeField(raw, 'code')
    const webauthnRaw = isPlainObject(raw.webauthn) ? raw.webauthn : null
    const webauthn =
      webauthnRaw && typeof webauthnRaw.challenge === 'string' && isPlainObject(webauthnRaw.response)
        ? {
            challenge: webauthnRaw.challenge,
            response: webauthnRaw.response as never,
          }
        : null
    const hasCode = code != null && code.length > 0
    const hasWebauthn = webauthn != null
    if (!ticket) return validationProblem(c, [{ field: 'ticket', code: 'validation.required' }])
    if (hasCode === hasWebauthn) {
      return validationProblem(c, [
        { field: hasCode ? 'webauthn' : 'code', code: 'validation.required' },
      ])
    }
    if (ticket.length > MAX_MFA_TOKEN_LENGTH) {
      return validationProblem(c, [{ field: 'ticket', code: 'validation.max_length' }])
    }
    const result = await completeFacilityMfa(pool, {
      ticket,
      ...(hasCode ? { code: code } : { webauthn: webauthn! }),
    })
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  /**
   * Start a WebAuthn assertion for an open MFA ticket (no person session yet).
   * The ticket names the person; the options never reveal whether that person exists beyond
   * what the login challenge already disclosed.
   */
  facility.post('/mfa/webauthn/begin', async (c) => {
    const ip = clientIpFromRequest(c.req.raw.headers)
    const limited = loginRateLimiter.take(`facility-mfa-webauthn:${ip}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const ticket = typeof raw.ticket === 'string' ? raw.ticket : ''
    if (!ticket) return validationProblem(c, [{ field: 'ticket', code: 'validation.required' }])
    if (ticket.length > MAX_MFA_TOKEN_LENGTH) {
      return validationProblem(c, [{ field: 'ticket', code: 'validation.max_length' }])
    }
    const challenge = await findOpenChallenge(pool, ticket)
    if (!challenge || challenge.purpose !== 'verify') {
      return problem(c, 'auth.mfa_ticket_invalid')
    }
    const started = await beginWebAuthnAuthentication(pool, {
      siteId: challenge.siteId,
      userId: challenge.userId,
    })
    if (!started.ok) return problem(c, started.code)
    return c.json({ options: started.options, serverTime: new Date().toISOString() })
  })

  return facility
}
