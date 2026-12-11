import { Hono, type Context } from 'hono'
import type pg from 'pg'
import {
  isUuidV4,
  validateAccessReviewRequest,
  validateEmergencyAccessId,
  validateEmergencyAccessReview,
  validateEmergencyAccessStatus,
} from '@kenelafia/api-contract'
import {
  INCIDENT_PLAYBOOK_PATH,
  validateOpenIncident,
  validateUpdateIncident,
  type SecurityIncidentsResponse,
} from '@kenelafia/api-contract'
import { getAuth, requirePermission } from '../../auth/auth.js'
import { problem, validationProblem } from '../../runtime/problem.js'
import { getPersonSession } from '../../auth/personSessionScope.js'
import { requireFreshAuth } from '../../auth/personSession.js'
import { accessAuditSessionId } from '../../audit/accessAuditDigest.js'
import { readSiteSecurity } from '../service.js'
import {
  listSecurityIncidents,
  openSecurityIncident,
  updateSecurityIncident,
} from '../../audit/securityIncidents.js'
import {
  entitlementExportCsv,
  exportEntitlements,
  latestEntitlementReview,
  recordEntitlementReview,
} from '../../audit/entitlementReview.js'
import {
  listEmergencyAccess,
  readEmergencyAccessReason,
  recordEmergencyAccessReview,
} from '../service/emergencyAccess.js'

export function createFacilityGovernanceRoutes(pool: pg.Pool): Hono {
  const authed = new Hono()

  /**
   * Access review: the latest one, and a new one with a decision for each open account (ADR 0002).
   */
  authed.get('/entitlement-review', async (c) => {
    const denied = await requirePermission(c, 'admin:users')
    if (denied) return denied
    const auth = getAuth(c)
    const latest = await latestEntitlementReview(pool, auth.siteId)
    return c.json({ latest })
  })

  authed.post('/entitlement-review', async (c) => {
    const denied = await requirePermission(c, 'admin:users')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const parsed = validateAccessReviewRequest(await c.req.json().catch(() => undefined))
    if (!parsed.ok) return validationProblem(c, [{ field: parsed.field, code: parsed.code }])
    const recorded = await recordEntitlementReview(pool, auth.siteId, auth.userId, parsed.value)
    if (!recorded.ok) return problem(c, recorded.code)
    return c.json({ latest: recorded.review }, 201)
  })

  /**
   * Download the roster with its attestation state (`?format=json` default, or `csv`). Journaled as
   * `entitlement-review.export`; carries no secret and no patient data.
   */
  authed.get('/entitlement-review/export', async (c) => {
    const denied = await requirePermission(c, 'admin:users')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const person = getPersonSession(c)
    const stepUp = requireFreshAuth(c, person)
    if (stepUp) return stepUp
    const format = c.req.query('format') ?? 'json'
    if (format !== 'json' && format !== 'csv') {
      return validationProblem(c, [{ field: 'format', code: 'validation.unknown_value' }])
    }
    const security = await readSiteSecurity(pool, auth.siteId)
    if (!security.ok) return problem(c, security.code)
    const reader = {
      siteId: auth.siteId,
      deviceId: auth.deviceId,
      userId: auth.userId,
      sessionId: accessAuditSessionId(person.sub, person.authTime),
    }
    const data = await exportEntitlements(pool, reader, security.security)
    if (format === 'csv') {
      return new Response(entitlementExportCsv(data), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="entitlement-review.csv"',
          'Cache-Control': 'no-store',
        },
      })
    }
    return c.json(data, 200, { 'Cache-Control': 'no-store' })
  })

  // ── Security incident register ───────────────────────────────────────────────────
  // Governance act (`admin:access`, like reading the access journal). The summary records the event,
  // never a person: the response carries the path of the playbook to follow.
  const incidentActor = (c: Context) => {
    const auth = getAuth(c)
    if (auth.userId === null) return null
    const person = getPersonSession(c)
    return {
      siteId: auth.siteId,
      deviceId: auth.deviceId,
      userId: auth.userId,
      sessionId: accessAuditSessionId(person.sub, person.authTime),
    }
  }

  authed.get('/security-incidents', async (c) => {
    const denied = await requirePermission(c, 'admin:access')
    if (denied) return denied
    const auth = getAuth(c)
    const body: SecurityIncidentsResponse = {
      incidents: await listSecurityIncidents(pool, auth.siteId),
      playbook: INCIDENT_PLAYBOOK_PATH,
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  authed.post('/security-incidents', async (c) => {
    const denied = await requirePermission(c, 'admin:access')
    if (denied) return denied
    const actor = incidentActor(c)
    if (!actor) return problem(c, 'auth.role_required')
    const validated = validateOpenIncident(await c.req.json().catch(() => undefined))
    if (!validated.ok) return validationProblem(c, [{ field: validated.field, code: validated.code }])
    const incident = await openSecurityIncident(pool, actor, validated.value)
    return c.json({ incident, playbook: INCIDENT_PLAYBOOK_PATH }, 201)
  })

  authed.patch('/security-incidents/:incidentId', async (c) => {
    const denied = await requirePermission(c, 'admin:access')
    if (denied) return denied
    const actor = incidentActor(c)
    if (!actor) return problem(c, 'auth.role_required')
    const incidentId = c.req.param('incidentId').trim()
    if (!isUuidV4(incidentId)) {
      return validationProblem(c, [{ field: 'incidentId', code: 'validation.invalid_uuid_v4' }])
    }
    const validated = validateUpdateIncident(await c.req.json().catch(() => undefined))
    if (!validated.ok) return validationProblem(c, [{ field: validated.field, code: validated.code }])
    const result = await updateSecurityIncident(pool, actor, incidentId, validated.value)
    if (!result.ok) return problem(c, result.code)
    return c.json({ incident: result.incident, playbook: INCIDENT_PLAYBOOK_PATH })
  })

  // ── Review of emergency accesses (ADR 0009) ──────────────────────────────────────
  // The journal's reader (`admin:access`) decides on each break-glass and safety override. The
  // reason and the decision each need a recent password proof, like an export of the journal.
  authed.get('/emergency-access', async (c) => {
    const denied = await requirePermission(c, 'admin:access')
    if (denied) return denied
    const actor = incidentActor(c)
    if (!actor) return problem(c, 'auth.role_required')
    const status = validateEmergencyAccessStatus(c.req.query('status'))
    if (!status.ok) return validationProblem(c, [{ field: status.field, code: status.code }])
    return c.json(await listEmergencyAccess(pool, actor, status.value))
  })

  authed.get('/emergency-access/:auditId/reason', async (c) => {
    const denied = await requirePermission(c, 'admin:access')
    if (denied) return denied
    const actor = incidentActor(c)
    if (!actor) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const id = validateEmergencyAccessId(c.req.param('auditId').trim())
    if (!id.ok) return validationProblem(c, [{ field: id.field, code: id.code }])
    const result = await readEmergencyAccessReason(pool, actor, id.value)
    if (!result.ok) return problem(c, result.code)
    return c.json({ reason: result.reason }, 200, { 'Cache-Control': 'no-store' })
  })

  authed.post('/emergency-access/:auditId/review', async (c) => {
    const denied = await requirePermission(c, 'admin:access')
    if (denied) return denied
    const actor = incidentActor(c)
    if (!actor) return problem(c, 'auth.role_required')
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const id = validateEmergencyAccessId(c.req.param('auditId').trim())
    if (!id.ok) return validationProblem(c, [{ field: id.field, code: id.code }])
    const body = validateEmergencyAccessReview(await c.req.json().catch(() => undefined))
    if (!body.ok) return validationProblem(c, [{ field: body.field, code: body.code }])
    const result = await recordEmergencyAccessReview(pool, actor, id.value, body.value.decision)
    if (!result.ok) return problem(c, result.code)
    return c.json({ review: result.review }, 201)
  })

  return authed
}
