import { Hono } from 'hono'
import type pg from 'pg'
import { isUuidV4 } from '@kenelafia/api-contract'
import { getAuth, requirePermission } from '../../auth/auth.js'
import { getPersonSession } from '../../auth/personSessionScope.js'
import { problem, validationProblem } from '../../runtime/problem.js'
import {
  linkMembership,
  linkPatient,
  requestChartAccess,
  sharedRecord,
} from '../../ecosystem/service.js'
import { BODY_REQUIRED, isPlainObject, requiredFields } from '../../runtime/body.js'

export function createFacilityEcosystemRoutes(pool: pg.Pool): Hono {
  const authed = new Hono()

  authed.post('/ecosystem/membership', async (c) => {
    const denied = await requirePermission(c, 'user:manage')
    if (denied) return denied
    const auth = getAuth(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const login = typeof raw.login === 'string' ? raw.login : ''
    const facilityUserId = typeof raw.facilityUserId === 'string' ? raw.facilityUserId.trim() : ''
    const missing = requiredFields({ login, facilityUserId })
    if (missing.length > 0) return validationProblem(c, missing)
    if (!isUuidV4(facilityUserId)) {
      return validationProblem(c, [{ field: 'facilityUserId', code: 'validation.invalid_uuid_v4' }])
    }
    const actor = { userId: getPersonSession(c).sub, deviceId: auth.deviceId }
    const result = await linkMembership(pool, auth.siteId, { login, facilityUserId }, actor)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  authed.post('/ecosystem/patient-link', async (c) => {
    const denied = await requirePermission(c, 'patient:write')
    if (denied) return denied
    const auth = getAuth(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const login = typeof raw.login === 'string' ? raw.login : ''
    const patientId = typeof raw.patientId === 'string' ? raw.patientId.trim() : ''
    const missing = requiredFields({ login, patientId })
    if (missing.length > 0) return validationProblem(c, missing)
    if (!isUuidV4(patientId)) {
      return validationProblem(c, [{ field: 'patientId', code: 'validation.invalid_uuid_v4' }])
    }
    const actor = { userId: getPersonSession(c).sub, deviceId: auth.deviceId }
    const result = await linkPatient(pool, auth.siteId, { login, patientId }, actor)
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body)
  })

  // A read, sent as a POST so the patient id travels in the body: no patient id in a URL (request
  // paths reach the access log and the edge), the same rule as the subject-request queue above.
  authed.post('/ecosystem/shared-record', async (c) => {
    const denied = await requirePermission(c, 'clinical:read')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const patientId = typeof raw.patientId === 'string' ? raw.patientId.trim() : ''
    if (!isUuidV4(patientId)) {
      return validationProblem(c, [{ field: 'patientId', code: 'validation.invalid_uuid_v4' }])
    }
    const body = await sharedRecord(pool, {
      siteId: auth.siteId,
      facilityUserId: auth.userId,
      patientId,
      deviceId: auth.deviceId,
    })
    return c.json(body)
  })

  // The clinician asks the patient to open their other establishments.
  authed.post('/ecosystem/access-request', async (c) => {
    const denied = await requirePermission(c, 'clinical:read')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const patientId = typeof raw.patientId === 'string' ? raw.patientId.trim() : ''
    if (!isUuidV4(patientId)) {
      return validationProblem(c, [{ field: 'patientId', code: 'validation.invalid_uuid_v4' }])
    }
    const reason =
      raw.reason === undefined ? undefined : typeof raw.reason === 'string' ? raw.reason : null
    if (reason === null) {
      return validationProblem(c, [{ field: 'reason', code: 'validation.invalid_type' }])
    }
    const result = await requestChartAccess(pool, {
      siteId: auth.siteId,
      facilityUserId: auth.userId,
      patientId,
      deviceId: auth.deviceId,
      reason,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json(result.body, 201)
  })

  return authed
}
