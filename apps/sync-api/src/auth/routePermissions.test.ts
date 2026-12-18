/**
 * The role × route matrix of the workstation surfaces: for every route, every role is either let
 * through or refused with `auth.role_required`, exactly as `ROLE_PERMISSIONS` declares.
 *
 * `rbac.test.ts` pins what each role holds; this file proves the server ENFORCES it, route by route:
 * without it, deleting the gate of `PATCH /facility/site-config`, `POST /facility/integrations/keys`
 * or `DELETE /facility/devices/:id` would leave the whole suite green.
 *
 * The two tables below ARE the access specification of these surfaces. A new route must be added to
 * one of them — the completeness case fails otherwise — so its access is a decision someone wrote
 * down, not an accident.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ROLE_PERMISSIONS, type Permission, type Role } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { mintPersonSession, PERSON_SESSION_HEADER, STEP_UP_MAX_AGE_SEC } from './personSession.js'
import { bindDeviceToRole, openTestPool, seedSignedInSite } from '../sync/testHelpers.js'

/** Routes that demand one permission, and which. */
const ROUTE_PERMISSION: Record<string, Permission> = {
  'PATCH /api/v1/facility/security': 'settings:write',
  'PATCH /api/v1/facility/site-config': 'settings:write',
  'POST /api/v1/facility/regenerate-installation-key': 'admin:sync',
  'GET /api/v1/facility/devices': 'admin:sync',
  'DELETE /api/v1/facility/devices/:deviceId': 'admin:sync',
  'GET /api/v1/facility/access-audit': 'admin:access',
  'GET /api/v1/facility/access-audit/export': 'admin:access',
  'GET /api/v1/facility/mfa/users': 'user:manage',
  'PATCH /api/v1/facility/mfa/users/:userId': 'user:manage',
  'POST /api/v1/facility/mfa/users/:userId/reset': 'user:manage',
  'POST /api/v1/facility/users/:userId/reopen': 'user:manage',
  'GET /api/v1/facility/integrations/keys': 'settings:write',
  'POST /api/v1/facility/integrations/keys': 'settings:write',
  'DELETE /api/v1/facility/integrations/keys/:keyId': 'settings:write',
  'GET /api/v1/facility/integrations/webhooks': 'settings:write',
  'POST /api/v1/facility/integrations/webhooks': 'settings:write',
  'DELETE /api/v1/facility/integrations/webhooks/:webhookId': 'settings:write',
  'POST /api/v1/facility/integrations/webhooks/:webhookId/enable': 'settings:write',
  'GET /api/v1/facility/subject-requests': 'patient:delete',
  'POST /api/v1/facility/subject-requests': 'patient:delete',
  'POST /api/v1/facility/subject-requests/:requestId/fulfill': 'patient:delete',
  'POST /api/v1/facility/subject-requests/:requestId/refuse': 'patient:delete',
  'POST /api/v1/facility/ecosystem/membership': 'user:manage',
  'POST /api/v1/facility/ecosystem/patient-link': 'patient:write',
  'POST /api/v1/facility/ecosystem/shared-record': 'clinical:read',
  'POST /api/v1/facility/ecosystem/access-request': 'clinical:read',
  'GET /api/v1/facility/entitlement-review': 'admin:users',
  'POST /api/v1/facility/entitlement-review': 'admin:users',
  'GET /api/v1/facility/entitlement-review/export': 'admin:users',
  'GET /api/v1/facility/security-incidents': 'admin:access',
  'POST /api/v1/facility/security-incidents': 'admin:access',
  'PATCH /api/v1/facility/security-incidents/:incidentId': 'admin:access',
  'GET /api/v1/facility/emergency-access': 'admin:access',
  'GET /api/v1/facility/emergency-access/:auditId/reason': 'admin:access',
  'POST /api/v1/facility/emergency-access/:auditId/review': 'admin:access',
  'GET /api/v1/facility/online-bookings': 'appointment:write',
  'POST /api/v1/facility/online-bookings/:bookingId/claim': 'appointment:write',
  'POST /api/v1/facility/online-bookings/:bookingId/release': 'appointment:write',
  'POST /api/v1/facility/online-bookings/:bookingId/import': 'appointment:write',
  'POST /api/v1/facility/booking-blocks': 'appointment:write',
  'GET /api/v1/facility/patient-actions': 'appointment:write',
  'POST /api/v1/facility/patient-actions/:actionId/claim': 'appointment:write',
  'POST /api/v1/facility/patient-actions/:actionId/applied': 'appointment:write',
  'POST /api/v1/facility/patient-actions/:actionId/rejected': 'appointment:write',
  'GET /api/v1/facility/sms': 'appointment:write',
  'GET /api/v1/facility/sms/demo-phone': 'appointment:write',
  'POST /api/v1/facility/sms/recalls': 'appointment:write',
  'POST /api/v1/facility/sms/test': 'settings:write',
  'GET /api/v1/facility/subscription': 'settings:write',
  'GET /api/v1/facility/verification-documents': 'verification:deposit',
  'POST /api/v1/facility/verification-documents/upload-url': 'verification:deposit',
  'POST /api/v1/facility/verification-documents/:documentId/complete': 'verification:deposit',
  'DELETE /api/v1/facility/verification-documents/:documentId': 'verification:deposit',
  'GET /api/v1/sync/telemetry': 'admin:sync',
  'GET /api/v1/sync/review': 'admin:sync',
  'DELETE /api/v1/sync/review/:changeId': 'admin:sync',
  'POST /api/v1/sync/review/:changeId/requeue': 'admin:sync',
  'GET /api/v1/data/summary': 'warehouse:read',
  'GET /api/v1/data/entities': 'warehouse:read',
  'GET /api/v1/data/omop': 'warehouse:read',
  'GET /api/v1/data/purges': 'warehouse:read',
  'GET /api/v1/fhir/R4/metadata': 'fhir:read',
  'GET /api/v1/fhir/R4/$export': 'fhir:read',
  'GET /api/v1/fhir/R4/Patient/$export': 'fhir:read',
  'POST /api/v1/fhir/R4/$export': 'fhir:read',
  'POST /api/v1/fhir/R4/Patient/$export': 'fhir:read',
  'POST /api/v1/fhir/R4/:resourceType/_search': 'fhir:read',
  'GET /api/v1/fhir/R4/:resourceType/:id': 'fhir:read',
  'GET /api/v1/fhir/R4/:resourceType': 'fhir:read',
}

/** Workstation routes that demand no single permission, and why. */
const NOT_ONE_PERMISSION: Record<string, string> = {
  'POST /api/v1/facility/join': 'joins a workstation with an installation key, before any role',
  'POST /api/v1/facility/login': 'signs a person in from a password, before any role',
  'POST /api/v1/facility/mfa/complete': "finishes that sign-in's second factor",
  'POST /api/v1/facility/mfa/webauthn/begin': "starts that sign-in's passkey challenge",
  'POST /api/v1/facility/session': 'mints the person session from the password',
  'POST /api/v1/facility/session/renew': 'any signed-in person renews their own session',
  'POST /api/v1/facility/logout': 'any signed-in person signs out',
  'POST /api/v1/facility/users': 'user:manage, or a person editing their own account (handler)',
  'GET /api/v1/facility/mfa': "a person's own second factor",
  'POST /api/v1/facility/mfa/setup': "a person's own second factor",
  'POST /api/v1/facility/mfa/confirm': "a person's own second factor",
  'POST /api/v1/facility/mfa/disable': "a person's own second factor",
  'GET /api/v1/facility/mfa/webauthn/credentials': "a person's own passkeys",
  'POST /api/v1/facility/mfa/webauthn/prove/begin': "a person's own passkeys",
  'POST /api/v1/facility/mfa/webauthn/register/begin': "a person's own passkeys",
  'POST /api/v1/facility/mfa/webauthn/register/finish': "a person's own passkeys",
  'DELETE /api/v1/facility/mfa/webauthn/credentials/:credentialId': "a person's own passkeys",
  'POST /api/v1/sync/push': 'decided per entity kind and field (sync.integration, sync.privileged)',
  'POST /api/v1/sync/audit': 'every workstation reports what it showed',
  'POST /api/v1/sync/telemetry': 'every workstation reports its technical counters',
  'GET /api/v1/sync/status': "the workstation's own sync position",
  'GET /api/v1/sync/summary': 'per-kind watermarks, filtered by role',
  'GET /api/v1/sync/entities/:entityType': 'decided per entity kind (canReadEntity)',
  'GET /api/v1/sync/purges': 'every workstation must receive erasure orders',
  'POST /api/v1/sync/attachments/:attachmentId/upload-url': 'decided per attached entity kind',
  'POST /api/v1/sync/attachments/:attachmentId/complete': 'decided per attached entity kind',
  'GET /api/v1/sync/attachments/:attachmentId/download-url': 'decided per attached entity kind',
  'GET /api/v1/facility/key-vault': "every member reads the wraps; their own opens the facility's key",
  'PUT /api/v1/facility/key-vault': 'decided per wrap: their own, or user:manage for a colleague',
  'GET /api/v1/facility/assistant': 'any signed-in person may see whether product help chat is on',
  'POST /api/v1/facility/assistant/chat': 'any signed-in person may ask how to use the product',
}

/**
 * Routes that also demand a recent password proof (`requireFreshAuth`): a live session left open,
 * or stolen, is not enough for them. Listed apart because the unit test of `requireFreshAuth` stays
 * green when a route stops calling it.
 */
const RECENT_PROOF = [
  'PATCH /api/v1/facility/security',
  'POST /api/v1/facility/regenerate-installation-key',
  'GET /api/v1/facility/access-audit/export',
  'GET /api/v1/facility/entitlement-review/export',
  'GET /api/v1/facility/emergency-access/:auditId/reason',
  'POST /api/v1/facility/emergency-access/:auditId/review',
  'POST /api/v1/facility/integrations/keys',
  'POST /api/v1/facility/integrations/webhooks',
  'POST /api/v1/facility/subject-requests/:requestId/fulfill',
  'POST /api/v1/facility/users',
  'POST /api/v1/facility/users/:userId/reopen',
  'PATCH /api/v1/facility/mfa/users/:userId',
  'POST /api/v1/facility/mfa/users/:userId/reset',
  'POST /api/v1/facility/mfa/disable',
  'POST /api/v1/facility/mfa/webauthn/prove/begin',
  'POST /api/v1/facility/mfa/webauthn/register/begin',
  'POST /api/v1/facility/mfa/webauthn/register/finish',
  'DELETE /api/v1/facility/mfa/webauthn/credentials/:credentialId',
]

/** Surfaces with an authentication of their own, outside the workstation role model. */
const OTHER_SURFACES = [
  '/api/v1/platform/', // the platform operator
  '/api/v1/ecosystem/', // a person's account across establishments
  '/api/v1/book/', // the public booking page
  '/api/v1/directory', // the public directory of facilities
  '/api/v1/manage/', // a patient's manage link, whose token opens one appointment
  '/api/v1/sms/', // the text-message gateway, by its receipt signature
  '/api/v1/integrations/', // a facility API key
]
const UNAUTHENTICATED = new Set([
  'GET /api/v1/health',
  'GET /api/v1/live',
  'GET /api/v1/ready',
  'GET /metrics',
  'POST /api/v1/enroll',
  'GET /api/v1/dev/enroll-secret',
  // The public professional page: the price list and a demo request.
  'GET /api/v1/plans',
  'POST /api/v1/leads',
])

const ROLES = Object.keys(ROLE_PERMISSIONS) as Role[]

let pool: pg.Pool
let signedIn: Record<Role, Record<string, string>>
/** The same workstations, holding a live session whose password proof is too old. */
let signedInLongAgo: Record<Role, Record<string, string>>

beforeAll(async () => {
  pool = await openTestPool()
  const { siteId } = await seedSignedInSite(pool)
  const authTimeSec = Math.floor(Date.now() / 1000) - (STEP_UP_MAX_AGE_SEC + 60)
  const entries = await Promise.all(
    ROLES.map(async (role) => {
      const [deviceId, userId] = [randomUUID(), randomUUID()]
      const { token, personSession } = await bindDeviceToRole(pool, siteId, deviceId, userId, role)
      const stale = await mintPersonSession({ userId, siteId, deviceId, authTimeSec })
      const headers = (session: string) => ({
        Authorization: `Bearer ${token}`,
        [PERSON_SESSION_HEADER]: session,
      })
      return { role, recent: headers(personSession), stale: headers(stale.token) }
    }),
  )
  const byRole = (pick: (e: (typeof entries)[number]) => Record<string, string>) =>
    Object.fromEntries(entries.map((e) => [e.role, pick(e)])) as Record<Role, Record<string, string>>
  signedIn = byRole((e) => e.recent)
  signedInLongAgo = byRole((e) => e.stale)
})

afterAll(async () => {
  await pool.end()
})

/** A concrete request for a route pattern: every parameter gets a well-formed value. */
function call(route: string, headers: Record<string, string>) {
  const [method, pattern] = route.split(' ')
  const path = pattern
    .replace(':entityType', 'Patient')
    .replace(':resourceType', 'Patient')
    .replace(/:\w+/g, () => randomUUID())
  return createApp(pool).request(path, {
    method,
    headers: { ...headers, 'Content-Type': 'application/json' },
    ...(method === 'GET' ? {} : { body: '{}' }),
  })
}

const holds = (role: Role, permission: Permission) => ROLE_PERMISSIONS[role].includes(permission)

describe('the access specification covers every workstation route', () => {
  it('names each route once, either with its permission or with why it has none', async () => {
    const routes = createApp(pool)
      .routes.filter((r) => r.method !== 'ALL')
      .map((r) => `${r.method} ${r.path}`)
    const workstation = [...new Set(routes)].filter(
      (r) =>
        !UNAUTHENTICATED.has(r) && !OTHER_SURFACES.some((prefix) => r.split(' ')[1].startsWith(prefix)),
    )

    expect(workstation.sort()).toEqual(
      [...Object.keys(ROUTE_PERMISSION), ...Object.keys(NOT_ONE_PERMISSION)].sort(),
    )
  })
})

describe.each(Object.entries(ROUTE_PERMISSION))('%s demands %s', (route, permission) => {
  const refused = ROLES.filter((role) => !holds(role, permission))
  const allowed = ROLES.filter((role) => holds(role, permission))

  it.each(refused)('refuses a workstation signed in as %s', async (role) => {
    const res = await call(route, signedIn[role])

    expect(res.status).toBe(403)
    expect(((await res.json()) as { code?: string }).code).toBe('auth.role_required')
  })

  it.each(allowed)('lets a workstation signed in as %s past the role check', async (role) => {
    const res = await call(route, signedIn[role])
    const code = res.status === 403 ? ((await res.json()) as { code?: string }).code : undefined

    expect(code).not.toBe('auth.role_required')
  })
})

describe.each(RECENT_PROOF)('%s demands a recent password proof', (route) => {
  const permission = ROUTE_PERMISSION[route]
  const role = ROLES.find((r) => !permission || holds(r, permission))!

  it('refuses a live session whose proof is too old, and only that session', async () => {
    const stale = await call(route, signedInLongAgo[role])
    const recent = await call(route, signedIn[role])

    expect(stale.status).toBe(401)
    expect(((await stale.json()) as { code?: string }).code).toBe('auth.step_up_required')
    const recentCode = recent.ok ? undefined : ((await recent.json()) as { code?: string }).code
    expect(recentCode).not.toBe('auth.step_up_required')
  })
})
