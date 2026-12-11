import { Hono } from 'hono'
import type pg from 'pg'
import {
  INTEGRATION_EVENTS_PAGE_DEFAULT,
  INTEGRATION_EVENTS_PAGE_MAX,
  isIntegrationEventCursor,
  type FieldError,
  type IntegrationEventsPage,
} from '@kenelafia/api-contract'
import { problem, validationProblem } from '../runtime/problem.js'
import { dataFeedRateLimiter } from '../runtime/rateLimit.js'
import { listEvents, resolveApiKey } from './service.js'

/** `?after=<cursor>&limit=<n>` for the events feed. An absent cursor reads from the start. */
function parseEventPageQuery(query: {
  after?: string
  limit?: string
}): { ok: true; after: string; limit: number } | { ok: false; errors: FieldError[] } {
  const errors: FieldError[] = []
  const after = query.after ?? '0'
  if (!isIntegrationEventCursor(after))
    errors.push({ field: 'after', code: 'validation.invalid_format' })
  let limit = INTEGRATION_EVENTS_PAGE_DEFAULT
  if (query.limit !== undefined) {
    if (!/^[1-9][0-9]{0,3}$/.test(query.limit)) {
      errors.push({ field: 'limit', code: 'validation.invalid_integer' })
    } else if (Number(query.limit) > INTEGRATION_EVENTS_PAGE_MAX) {
      errors.push({ field: 'limit', code: 'validation.max_value' })
    } else {
      limit = Number(query.limit)
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, after, limit }
}

export function createIntegrationRoutes(pool: pg.Pool): Hono {
  const integrations = new Hono()

  integrations.get('/events', async (c) => {
    const header = c.req.header('Authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
    const resolved = token ? await resolveApiKey(pool, token) : null
    if (!resolved) return problem(c, 'integrations.unknown_key')
    const limited = dataFeedRateLimiter.take(`integrations:${resolved.keyId}`)
    if (!limited.allowed) {
      c.header('Retry-After', String(limited.retryAfterSec))
      return problem(c, 'rate.limited')
    }
    const page = parseEventPageQuery({ after: c.req.query('after'), limit: c.req.query('limit') })
    if (!page.ok) return validationProblem(c, page.errors)
    const body = await listEvents(pool, resolved.siteId, page)
    return c.json({ ...body, serverTime: new Date().toISOString() } satisfies IntegrationEventsPage)
  })

  return integrations
}
