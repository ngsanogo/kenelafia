import { Hono } from 'hono'
import type { Context, MiddlewareHandler, Next } from 'hono'
import { cors } from 'hono/cors'
import { bodyLimit } from 'hono/body-limit'
import { SYNC_LIMITS } from '@kenelafia/api-contract'
import type pg from 'pg'
import { authMiddleware, getAuth } from './auth/auth.js'
import { isDatabaseUnavailable } from './db/db.js'
import { authedSyncRateLimiter } from './runtime/rateLimit.js'
import { resolveCorsOrigin } from './config.js'
import { errorCode, errorName, log, traceMiddleware } from './runtime/observability.js'
import { problem } from './runtime/problem.js'
import { requestDeadline } from './runtime/requestDeadline.js'
import { DATABASE_RETRY_AFTER_SEC, HTTP_HANDLER_TIMEOUT_MS } from './runtime/timeouts.js'
import { ASSISTANT_HANDLER_TIMEOUT_MS } from './assistant/config.js'
import { registerHealthRoutes } from './health/routes.js'
import { createPlatformRoutes } from './platform/routes.js'
import { createFacilityRoutes } from './facility/routes.js'
import { createDataRoutes } from './data/routes.js'
import { createFhirRoutes } from './fhir/routes.js'
import { registerEnrollmentRoutes } from './enrollment/routes.js'
import { registerSyncRoutes } from './sync/routes.js'
import { personSessionScope } from './auth/personSessionScope.js'
import { createAttachmentRoutes } from './attachments/routes.js'
import {
  createDirectoryRoutes,
  createManageRoutes,
  createPublicBookingRoutes,
} from './booking/routes.js'
import { createSmsReceiptRoutes } from './sms/routes.js'
import { createEcosystemRoutes } from './ecosystem/routes.js'
import { createIntegrationRoutes } from './integrations/routes.js'
import { createPublicLeadRoutes, createPublicPlanRoutes } from './commercial/routes.js'

/**
 * App factory — wiring only. Cross-cutting middleware first (trace, error envelope, CORS), then
 * every route group. The handlers live in foldered concerns (`health/`, `enrollment/`,
 * `sync/`, `platform/`, `facility/`, `attachments/`, …). Hono routing depends on registration
 * order (middleware and wildcard interactions), so this file is the one place that decides that
 * order.
 */
export function createApp(pool: pg.Pool): Hono {
  const app = new Hono()

  // First in the chain: everything logged or thrown below must carry a trace id.
  app.use('*', traceMiddleware())

  app.onError((err, c) => {
    // Name only — an exception message can quote SQL or a patient row.
    if (isDatabaseUnavailable(err)) {
      log('error', 'database_unavailable', { error: errorName(err), code: errorCode(err) })
      c.header('Retry-After', String(DATABASE_RETRY_AFTER_SEC))
      return problem(c, 'database.unavailable')
    }
    log('error', 'unhandled_exception', { error: errorName(err), code: errorCode(err) })
    return problem(c, 'internal.unexpected_error')
  })

  app.use(
    '*',
    cors({
      origin: resolveCorsOrigin(),
      allowHeaders: [
        'Authorization',
        'Content-Type',
        'X-Sync-Enroll-Secret',
        'X-Site-Enroll-Token',
        'X-Person-Session',
        'X-Ecosystem-Session',
      ],
    }),
  )

  // Wall-clock bound for every handler, AFTER cors on purpose: the timeout answers with a
  // problem document, and a response the browser cannot read because it lost its CORS headers is
  // indistinguishable from the dropped socket this replaces. Before `bodyLimit` and before auth,
  // so the budget covers the whole chain — an oversized body and a stalled auth lookup are both
  // work that must be bounded. The product assistant may wait on a local model longer than a sync
  // call (ADR 0022); its path alone takes the wider budget.
  const deadlineForPath: MiddlewareHandler = async (c, next) => {
    const budget =
      c.req.method === 'POST' && c.req.path.endsWith('/assistant/chat')
        ? ASSISTANT_HANDLER_TIMEOUT_MS
        : HTTP_HANDLER_TIMEOUT_MS
    return requestDeadline(budget)(c, next)
  }
  app.use('*', deadlineForPath)

  // Default body ceiling for every route: without it, /enroll, the logins, /facility/users and the
  // platform routes parse unbounded JSON, so an attacker can make the server buffer an arbitrarily
  // large body on an unauthenticated path.
  // The ceiling is the largest legitimate body — a full push batch (SYNC_LIMITS.maxPushBodyBytes) —
  // so it never rejects a valid request while capping every route uniformly. Attachment FILE bytes
  // do not pass through here: they go straight to object storage via a presigned URL, so this limit
  // does not constrain X-ray size. This runs before auth on purpose: an oversized body is rejected
  // before the server spends anything authenticating it.
  app.use(
    '*',
    bodyLimit({
      maxSize: SYNC_LIMITS.maxPushBodyBytes,
      onError: (c) => problem(c, 'request.payload_too_large'),
    }),
  )

  registerHealthRoutes(app, pool)

  app.route('/api/v1/platform', createPlatformRoutes(pool))
  app.route('/api/v1/facility', createFacilityRoutes(pool))
  // Data-extraction feed for warehouse ETL — self-contained group: its own auth gate,
  // per-device rate limiter and `warehouse:read` RBAC middleware live inside `createDataRoutes`.
  app.route('/api/v1/data', createDataRoutes(pool))
  app.route('/api/v1/fhir/R4', createFhirRoutes(pool))

  // Enrollment groups `POST /api/v1/enroll` with the dev-only `GET /api/v1/dev/enroll-secret`.
  // Registering it here, after the facility mount, is inert: none of the earlier groups registers
  // a wildcard or prefix that can match its path, so no request routes differently.
  registerEnrollmentRoutes(app, pool)
  // Public patient booking. Outside `/sync` and `/facility`: no device bearer,
  // no chart. Staff import is a route on the facility group.
  app.route('/api/v1/book', createPublicBookingRoutes(pool))
  app.route('/api/v1/manage', createManageRoutes(pool))
  app.route('/api/v1/directory', createDirectoryRoutes(pool))
  // The offers and the demo request of the public professional page: no
  // account, rate-limited per address like the directory.
  app.route('/api/v1/plans', createPublicPlanRoutes(pool))
  app.route('/api/v1/leads', createPublicLeadRoutes(pool))
  app.route('/api/v1/sms', createSmsReceiptRoutes(pool))
  // One account across establishments. No device bearer: the person is not inside
  // a facility yet. Chart bytes stay on the facility routes, behind the person session.
  app.route('/api/v1/ecosystem', createEcosystemRoutes(pool))
  // Machine integrations: API key, events without chart fields.
  app.route('/api/v1/integrations', createIntegrationRoutes(pool))

  // Authenticated sync group: the auth gate wraps the whole sub-app before any route registration,
  // `attachments/` mounts after the sync routes, and the sub-app mounts at `/api/v1/sync` last.
  const authed = new Hono()
  authed.use('*', authMiddleware(pool))
  // Per-device rate limit for the whole authenticated group. Installed AFTER the auth gate
  // so `getAuth` is populated, and BEFORE the routes so it covers push, pull, audit, telemetry,
  // review AND the `attachments/` sub-group mounted below — a stolen device token cannot flood any
  // of them past `authedSyncRateLimiter`. Fail-closed: an exceeded bucket refuses (429), it never
  // lets traffic through.
  authed.use('*', async (c: Context, next: Next) => {
    const { deviceId } = getAuth(c)
    const limited = authedSyncRateLimiter.take(`sync:${deviceId}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    return next()
  })
  // Person session on every route of the group except the reasoned exemptions. After the
  // rate limiter, so a flood of token-less requests is still counted; before the routes, so the
  // refusal comes before any permission check or body read.
  authed.use('*', personSessionScope())
  registerSyncRoutes(authed, pool)
  authed.route('/attachments', createAttachmentRoutes(pool))
  app.route('/api/v1/sync', authed)

  return app
}
