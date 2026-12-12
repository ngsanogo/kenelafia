import { Hono } from 'hono'
import type pg from 'pg'
import { isUuidV4 } from '@kenelafia/api-contract'
import {
  isMfaMode,
  type FacilityMfaConfirmResponse,
  type FacilityMfaSetupResponse,
  type FacilityMfaStatusResponse,
} from '@kenelafia/api-contract'
import { getAuth, requirePermission } from '../../auth/auth.js'
import { readSiteSecurity } from '../service.js'
import { problem, validationProblem } from '../../runtime/problem.js'
import { getPersonSession } from '../../auth/personSessionScope.js'
import { requireFreshAuth } from '../../auth/personSession.js'
import {
  confirmOwnEnrollment,
  disableOwnMfa,
  listMfaUsers,
  proveSecondFactor,
  readOwnMfaStatus,
  removeOwnPasskey,
  resetUserMfa,
  setUserMfaMode,
  startOwnEnrollment,
  type SecondFactorProof,
} from '../../mfa/service.js'
import {
  beginWebAuthnAuthentication,
  beginWebAuthnRegistration,
  finishWebAuthnRegistration,
  listWebAuthnCredentials,
  passkeyAnswerField,
} from '../../mfa/webauthn.js'
import { BODY_REQUIRED, codeField, isPlainObject } from '../../runtime/body.js'

/** The second factor shown again in a request body (`FacilityMfaProof`); empty when there is none. */
function proofIn(raw: unknown): SecondFactorProof {
  if (!isPlainObject(raw)) return {}
  return { currentCode: codeField(raw, 'currentCode'), webauthn: passkeyAnswerField(raw.webauthn) }
}

export function createFacilityMfaRoutes(pool: pg.Pool): Hono {
  const authed = new Hono()

  authed.get('/mfa/users', async (c) => {
    const denied = await requirePermission(c, 'user:manage')
    if (denied) return denied
    const auth = getAuth(c)
    const security = await readSiteSecurity(pool, auth.siteId)
    if (!security.ok) return problem(c, security.code)
    const body = await listMfaUsers(pool, auth.siteId, security.security)
    return c.json({ ...body, serverTime: new Date().toISOString() })
  })

  /** An administrator sets a person's requirement (`inherit` / `required` / `off`). Audited. */
  authed.patch('/mfa/users/:userId', async (c) => {
    const denied = await requirePermission(c, 'user:manage')
    if (denied) return denied
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const userId = c.req.param('userId').trim()
    if (!isUuidV4(userId))
      return validationProblem(c, [{ field: 'userId', code: 'validation.invalid_uuid_v4' }])
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw) || !isMfaMode(raw.mfaMode)) {
      return validationProblem(c, [{ field: 'mfaMode', code: 'validation.unknown_value' }])
    }
    const security = await readSiteSecurity(pool, auth.siteId)
    if (!security.ok) return problem(c, security.code)
    const result = await setUserMfaMode(pool, {
      siteId: auth.siteId,
      actorUserId: auth.userId,
      deviceId: auth.deviceId,
      userId,
      mode: raw.mfaMode,
      mandatory: security.security.mfaMandatory,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json({ mfaMode: result.mfaMode, serverTime: new Date().toISOString() })
  })

  /**
   * An administrator resets a person's authenticator (lost phone): the person enrols again at the
   * next challenged sign-in. Not on oneself (`auth.role_required`). Audited.
   */
  authed.post('/mfa/users/:userId/reset', async (c) => {
    const denied = await requirePermission(c, 'user:manage')
    if (denied) return denied
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const userId = c.req.param('userId').trim()
    if (!isUuidV4(userId))
      return validationProblem(c, [{ field: 'userId', code: 'validation.invalid_uuid_v4' }])
    const result = await resetUserMfa(pool, {
      siteId: auth.siteId,
      actorUserId: auth.userId,
      deviceId: auth.deviceId,
      userId,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  /** The signed-in person's own second-factor state, for "My profile". */
  authed.get('/mfa', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const security = await readSiteSecurity(pool, auth.siteId)
    if (!security.ok) return problem(c, security.code)
    const siteEnabled = security.security.mfaNewDeviceEnabled
    const status = await readOwnMfaStatus(
      pool,
      auth.siteId,
      auth.userId,
      siteEnabled,
      security.security.mfaMandatory,
    )
    if (!status.ok) return problem(c, status.code)
    const body: FacilityMfaStatusResponse = {
      enrolled: status.enrolled,
      mfaMode: status.mfaMode,
      siteEnabled,
      requiredBy: status.requiredBy,
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  /**
   * Start (or rotate) one's own authenticator. The candidate stays pending until `/mfa/confirm`.
   * Whoever already holds a second factor shows it (`FacilityMfaProof`), here and on passkeys.
   */
  authed.post('/mfa/setup', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const result = await startOwnEnrollment(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
      proof: proofIn(await c.req.json().catch(() => undefined)),
    })
    if (!result.ok) return problem(c, result.code)
    const body: FacilityMfaSetupResponse = {
      totpSecret: result.totpSecret,
      otpauthUrl: result.otpauthUrl,
      expiresAt: result.expiresAt.toISOString(),
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  authed.post('/mfa/confirm', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const raw: unknown = await c.req.json().catch(() => undefined)
    const code = isPlainObject(raw) ? codeField(raw, 'code') : undefined
    if (!code) return validationProblem(c, [{ field: 'code', code: 'validation.required' }])
    const result = await confirmOwnEnrollment(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
      deviceId: auth.deviceId,
      code,
    })
    if (!result.ok) return problem(c, result.code)
    const body: FacilityMfaConfirmResponse = {
      mfaTrustToken: result.mfaTrustToken,
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  /** Turn one's own authenticator off: a valid code, and only when nobody requires it. */
  authed.post('/mfa/disable', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const raw: unknown = await c.req.json().catch(() => undefined)
    const code = isPlainObject(raw) ? codeField(raw, 'code') : undefined
    if (!code) return validationProblem(c, [{ field: 'code', code: 'validation.required' }])
    const security = await readSiteSecurity(pool, auth.siteId)
    if (!security.ok) return problem(c, security.code)
    const result = await disableOwnMfa(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
      deviceId: auth.deviceId,
      siteEnabled: security.security.mfaNewDeviceEnabled,
      mandatory: security.security.mfaMandatory,
      code,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  // ── WebAuthn / passkeys (phishing-resistant second factor) ─────────────────────────────────
  authed.get('/mfa/webauthn/credentials', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const credentials = await listWebAuthnCredentials(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
    })
    return c.json({ credentials, serverTime: new Date().toISOString() })
  })

  /** Asks for one of the person's own passkeys, to prove a change to their second factor. */
  authed.post('/mfa/webauthn/prove/begin', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const started = await beginWebAuthnAuthentication(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
    })
    if (!started.ok) return problem(c, started.code)
    return c.json({ options: started.options, serverTime: new Date().toISOString() })
  })

  authed.post('/mfa/webauthn/register/begin', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    // Proven here alone: `finish` answers the challenge this issues, and nothing else.
    const proven = await proveSecondFactor(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
      proof: proofIn(await c.req.json().catch(() => undefined)),
    })
    if (!proven.ok) return problem(c, proven.code)
    const started = await beginWebAuthnRegistration(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
    })
    if (!started.ok) return problem(c, started.code)
    return c.json({ options: started.options, serverTime: new Date().toISOString() })
  })

  authed.post('/mfa/webauthn/register/finish', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw) || !isPlainObject(raw.response) || typeof raw.challenge !== 'string') {
      return validationProblem(c, [BODY_REQUIRED])
    }
    const finished = await finishWebAuthnRegistration(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
      deviceId: auth.deviceId,
      response: raw.response as never,
      challenge: raw.challenge,
    })
    if (!finished.ok) return problem(c, finished.code)
    return c.json({
      credentialId: finished.credentialId,
      serverTime: new Date().toISOString(),
    })
  })

  authed.delete('/mfa/webauthn/credentials/:credentialId', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const credentialId = c.req.param('credentialId').trim()
    if (!credentialId) {
      return validationProblem(c, [{ field: 'credentialId', code: 'validation.required' }])
    }
    const proof = proofIn(await c.req.json().catch(() => undefined))
    const security = await readSiteSecurity(pool, auth.siteId)
    if (!security.ok) return problem(c, security.code)
    const removed = await removeOwnPasskey(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
      deviceId: auth.deviceId,
      credentialId,
      siteEnabled: security.security.mfaNewDeviceEnabled,
      mandatory: security.security.mfaMandatory,
      proof,
    })
    if (!removed.ok) return problem(c, removed.code)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  return authed
}
