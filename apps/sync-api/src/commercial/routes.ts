/**
 * Commercial HTTP: public offers and demo requests; operator plans/leads/contracts on `/platform`;
 * administrator contract read on `/facility`. SQL lives in `./service.js`.
 */
import { Hono } from 'hono'
import type pg from 'pg'
import {
  isLeadStatus,
  isPlanId,
  isUuidV4,
  parseLeadRequest,
  validateLeadStatusUpdate,
  validateNewPlan,
  validatePlanFields,
  validateSiteSubscription,
  type PlatformPlansResponse,
  type PublicPlansResponse,
  type SalesLeadsResponse,
} from '@kenelafia/api-contract'
import { getAuth, requirePermission } from '../auth/auth.js'
import { getPlatformAuth } from '../platform/auth.js'
import { problem, validationProblem } from '../runtime/problem.js'
import {
  bookingReadRateLimiter,
  clientIpFromRequest,
  leadRateLimiter,
  type RateLimitResult,
} from '../runtime/rateLimit.js'
import {
  createPlan,
  deletePlan,
  facilitySubscription,
  listLeads,
  listPlatformPlans,
  listPublicPlans,
  recordLead,
  setLeadStatus,
  setSiteSubscription,
  updatePlan,
} from './service.js'

function refused(c: Parameters<typeof problem>[0], bucket: RateLimitResult): Response | undefined {
  if (bucket.allowed) return undefined
  c.header('Retry-After', String(bucket.retryAfterSec))
  return problem(c, 'rate.limited')
}

/** `GET /api/v1/plans` — public, per-address rate limit, 5-minute shared cache. */
export function createPublicPlanRoutes(pool: pg.Pool): Hono {
  const plans = new Hono()
  plans.get('/', async (c) => {
    const limited = refused(
      c,
      bookingReadRateLimiter.take(`plans:${clientIpFromRequest(c.req.raw.headers)}`),
    )
    if (limited) return limited
    const body: PublicPlansResponse = { plans: await listPublicPlans(pool) }
    return c.json(body, 200, { 'Cache-Control': 'public, max-age=300' })
  })
  return plans
}

/**
 * `POST /api/v1/leads` — public demo request: strict validation, tight per-address budget, and a
 * honeypot field answered like a stored request so a robot learns nothing.
 */
export function createPublicLeadRoutes(pool: pg.Pool): Hono {
  const leads = new Hono()
  leads.post('/', async (c) => {
    const limited = refused(c, leadRateLimiter.take(`lead:${clientIpFromRequest(c.req.raw.headers)}`))
    if (limited) return limited
    const parsed = parseLeadRequest(await c.req.json().catch(() => undefined))
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    if (!parsed.trap) await recordLead(pool, parsed.value)
    return c.json({ ok: true }, 201)
  })
  return leads
}

/** Operator plans, leads and contracts on the authenticated `/platform` group. */
export function mountPlatformCommercialRoutes(authed: Hono, pool: pg.Pool): void {
  authed.get('/plans', async (c) => {
    const body: PlatformPlansResponse = { plans: await listPlatformPlans(pool) }
    return c.json(body)
  })

  authed.post('/plans', async (c) => {
    const parsed = validateNewPlan(await c.req.json().catch(() => undefined))
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await createPlan(pool, parsed.value, getPlatformAuth(c).operatorId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ plan: result.plan }, 201)
  })

  authed.put('/plans/:planId', async (c) => {
    const planId = c.req.param('planId')
    if (!isPlanId(planId)) return problem(c, 'plan.not_found')
    const parsed = validatePlanFields(await c.req.json().catch(() => undefined))
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await updatePlan(pool, planId, parsed.value, getPlatformAuth(c).operatorId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ plan: result.plan })
  })

  authed.delete('/plans/:planId', async (c) => {
    const planId = c.req.param('planId')
    if (!isPlanId(planId)) return problem(c, 'plan.not_found')
    const result = await deletePlan(pool, planId, getPlatformAuth(c).operatorId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })

  authed.get('/leads', async (c) => {
    const status = c.req.query('status')
    if (status !== undefined && !isLeadStatus(status)) {
      return validationProblem(c, [{ field: 'status', code: 'validation.unknown_value' }])
    }
    const body: SalesLeadsResponse = { leads: await listLeads(pool, status ?? null) }
    return c.json(body)
  })

  authed.patch('/leads/:leadId', async (c) => {
    const leadId = c.req.param('leadId')
    if (!isUuidV4(leadId)) return problem(c, 'lead.not_found')
    const parsed = validateLeadStatusUpdate(await c.req.json().catch(() => undefined))
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await setLeadStatus(pool, leadId, parsed.value.status, getPlatformAuth(c).operatorId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ lead: result.lead })
  })

  authed.put('/sites/:siteId/subscription', async (c) => {
    const siteId = c.req.param('siteId').trim()
    const parsed = validateSiteSubscription(await c.req.json().catch(() => undefined))
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await setSiteSubscription(pool, siteId, parsed.value, getPlatformAuth(c).operatorId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true })
  })
}

/**
 * `GET /facility/subscription` — administrator reads their contract (`settings:write`); person
 * session applies via the authenticated `/facility` group.
 */
export function createFacilitySubscriptionRoutes(pool: pg.Pool): Hono {
  const routes = new Hono()
  routes.get('/subscription', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const body = await facilitySubscription(pool, getAuth(c).siteId)
    if (!body) return problem(c, 'site.not_found')
    return c.json(body, 200, { 'Cache-Control': 'no-store' })
  })
  return routes
}
