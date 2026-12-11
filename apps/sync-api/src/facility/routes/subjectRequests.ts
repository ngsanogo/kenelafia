import { Hono } from 'hono'
import type pg from 'pg'
import { isUuidV4 } from '@kenelafia/api-contract'
import { isStaffSubjectRequestKind, isSubjectRequestKind } from '@kenelafia/api-contract'
import { getAuth, requirePermission } from '../../auth/auth.js'
import { problem, validationProblem } from '../../runtime/problem.js'
import { getPersonSession } from '../../auth/personSessionScope.js'
import { requireFreshAuth } from '../../auth/personSession.js'
import {
  fulfillSubjectRequest,
  listSubjectRequests,
  openStaffSubjectRequest,
  refuseSubjectRequest,
} from '../../rights/service.js'
import { BODY_REQUIRED, isPlainObject } from '../../runtime/body.js'

export function createFacilitySubjectRequestRoutes(pool: pg.Pool): Hono {
  const authed = new Hono()

  // Data-subject requests. This queue is the ONE door to a copy or an erasure
  // of a record: there is no direct erase route any more, so every erasure is a request with its
  // filer, its honouring and its audit rows — and no patient id ever travels in a URL (request
  // paths reach the access log; request ids name no one).
  authed.get('/subject-requests', async (c) => {
    const denied = await requirePermission(c, 'patient:delete')
    if (denied) return denied
    const requests = await listSubjectRequests(pool, getAuth(c).siteId)
    return c.json({ requests, serverTime: new Date().toISOString() })
  })

  authed.post('/subject-requests', async (c) => {
    const denied = await requirePermission(c, 'patient:delete')
    if (denied) return denied
    const auth = getAuth(c)
    // A request we cannot attribute is one we cannot account for: fail closed, as the erasure did.
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    if (!isSubjectRequestKind(raw.kind)) {
      return validationProblem(c, [{ field: 'kind', code: 'validation.unknown_value' }])
    }
    // The account belongs to the person; staff do not file its deletion for them.
    if (!isStaffSubjectRequestKind(raw.kind)) return problem(c, 'subject.account_deletion_patient_only')
    const patientId = typeof raw.patientId === 'string' ? raw.patientId.trim() : ''
    if (!isUuidV4(patientId)) {
      return validationProblem(c, [{ field: 'patientId', code: 'validation.invalid_uuid_v4' }])
    }
    const opened = await openStaffSubjectRequest(pool, {
      siteId: auth.siteId,
      kind: raw.kind,
      patientId,
      actor: { userId: auth.userId, deviceId: auth.deviceId },
    })
    if (!opened.ok) return problem(c, opened.code)
    return c.json(
      { created: opened.created, request: opened.request, serverTime: new Date().toISOString() },
      opened.created ? 201 : 200,
    )
  })

  authed.post('/subject-requests/:requestId/fulfill', async (c) => {
    const denied = await requirePermission(c, 'patient:delete')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const requestId = c.req.param('requestId').trim()
    if (!isUuidV4(requestId)) {
      return validationProblem(c, [{ field: 'requestId', code: 'validation.invalid_uuid_v4' }])
    }
    const result = await fulfillSubjectRequest(pool, auth.siteId, requestId, {
      userId: auth.userId,
      deviceId: auth.deviceId,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json({
      complete: result.complete,
      request: result.request,
      access: result.access,
      erasure: result.erasure,
      accountDeleted: result.accountDeleted,
      serverTime: new Date().toISOString(),
    })
  })

  authed.post('/subject-requests/:requestId/refuse', async (c) => {
    const denied = await requirePermission(c, 'patient:delete')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const requestId = c.req.param('requestId').trim()
    if (!isUuidV4(requestId)) {
      return validationProblem(c, [{ field: 'requestId', code: 'validation.invalid_uuid_v4' }])
    }
    const result = await refuseSubjectRequest(pool, auth.siteId, requestId, {
      userId: auth.userId,
      deviceId: auth.deviceId,
    })
    if (!result.ok) return problem(c, result.code)
    return c.json({ request: result.request, serverTime: new Date().toISOString() })
  })

  return authed
}
