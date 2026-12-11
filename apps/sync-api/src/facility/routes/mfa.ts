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
  readOwnMfaStatus,
  resetUserMfa,
  setUserMfaMode,
  startOwnEnrollment,
} from '../../mfa/service.js'
import {
  beginWebAuthnRegistration,
  deleteWebAuthnCredential,
  finishWebAuthnRegistration,
  listWebAuthnCredentials,
} from '../../mfa/webauthn.js'
import { BODY_REQUIRED, codeField, isPlainObject } from '../../runtime/body.js'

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
   * Start (or rotate) one's own authenticator. The candidate stays pending until `/mfa/confirm`;
   * rotating an enrolled one takes `currentCode` from the current authenticator.
   */
  authed.post('/mfa/setup', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const raw: unknown = await c.req.json().catch(() => ({}))
    const currentCode = isPlainObject(raw) ? codeField(raw, 'currentCode') : undefined
    const result = await startOwnEnrollment(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
      currentCode,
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

  authed.post('/mfa/webauthn/register/begin', async (c) => {
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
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
    const deleted = await deleteWebAuthnCredential(pool, {
      siteId: auth.siteId,
      userId: auth.userId,
      credentialId,
    })
    if (!deleted) return problem(c, 'auth.webauthn_failed')
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  return authed
}
