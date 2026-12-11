import { Hono } from 'hono'
import type pg from 'pg'
import { isUuidV4 } from '@kenelafia/api-contract'
import { API_KEY_NAME_MAX_LENGTH, isWebhookEventKind } from '@kenelafia/api-contract'
import { getAuth, requirePermission } from '../../auth/auth.js'
import { requireFreshAuth } from '../../auth/personSession.js'
import { getPersonSession } from '../../auth/personSessionScope.js'
import { problem, validationProblem } from '../../runtime/problem.js'
import {
  createApiKey,
  createWebhook,
  deleteWebhook,
  enableWebhook,
  listApiKeys,
  listWebhooks,
  revokeApiKey,
} from '../../integrations/service.js'
import { BODY_REQUIRED, isPlainObject } from '../../runtime/body.js'

export function createFacilityIntegrationsRoutes(pool: pg.Pool): Hono {
  const authed = new Hono()

  // ── Facility integrations ────────────────────────────────────────────
  // Every act here needs `settings:write` and a bound person: creating a key or a webhook opens a
  // channel out of the facility, and the access journal must name who opened or closed it.

  authed.get('/integrations/keys', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const keys = await listApiKeys(pool, getAuth(c).siteId)
    return c.json({ keys, serverTime: new Date().toISOString() })
  })

  authed.post('/integrations/keys', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const raw: unknown = await c.req.json().catch(() => undefined)
    const name = isPlainObject(raw) && typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!name) return validationProblem(c, [{ field: 'name', code: 'validation.required' }])
    if (name.length > API_KEY_NAME_MAX_LENGTH) {
      return validationProblem(c, [{ field: 'name', code: 'validation.max_length' }])
    }
    const key = await createApiKey(pool, auth.siteId, name, {
      userId: auth.userId,
      deviceId: auth.deviceId,
    })
    return c.json(key, 201)
  })

  authed.delete('/integrations/keys/:keyId', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const keyId = c.req.param('keyId').trim()
    if (!isUuidV4(keyId))
      return validationProblem(c, [{ field: 'keyId', code: 'validation.invalid_uuid_v4' }])
    const ok = await revokeApiKey(pool, auth.siteId, keyId, {
      userId: auth.userId,
      deviceId: auth.deviceId,
    })
    if (!ok) return problem(c, 'integrations.key_not_found')
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  authed.get('/integrations/webhooks', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const webhooks = await listWebhooks(pool, getAuth(c).siteId)
    return c.json({ webhooks, serverTime: new Date().toISOString() })
  })

  authed.post('/integrations/webhooks', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const stepUp = requireFreshAuth(c, getPersonSession(c))
    if (stepUp) return stepUp
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const raw: unknown = await c.req.json().catch(() => undefined)
    if (!isPlainObject(raw)) return validationProblem(c, [BODY_REQUIRED])
    const url = typeof raw.url === 'string' ? raw.url.trim() : ''
    if (!url) return validationProblem(c, [{ field: 'url', code: 'validation.required' }])
    // An unknown kind is refused, not dropped: a receiver set up for an event this server does not
    // emit would wait for it forever.
    const rawEvents: unknown[] = Array.isArray(raw.events) ? raw.events : []
    if (rawEvents.length === 0) {
      return validationProblem(c, [{ field: 'events', code: 'validation.required' }])
    }
    if (!rawEvents.every(isWebhookEventKind)) {
      return validationProblem(c, [{ field: 'events', code: 'validation.unknown_value' }])
    }
    const created = await createWebhook(
      pool,
      auth.siteId,
      { url, events: rawEvents },
      { userId: auth.userId, deviceId: auth.deviceId },
    )
    if (created.ok) return c.json(created.body, 201)
    if ('code' in created) return problem(c, created.code)
    return validationProblem(c, [{ field: created.field, code: 'validation.invalid_format' }])
  })

  authed.delete('/integrations/webhooks/:webhookId', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const webhookId = c.req.param('webhookId').trim()
    if (!isUuidV4(webhookId)) {
      return validationProblem(c, [{ field: 'webhookId', code: 'validation.invalid_uuid_v4' }])
    }
    const ok = await deleteWebhook(pool, auth.siteId, webhookId, {
      userId: auth.userId,
      deviceId: auth.deviceId,
    })
    if (!ok) return problem(c, 'integrations.webhook_not_found')
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  // Back on after the server switched it off for repeated failures.
  authed.post('/integrations/webhooks/:webhookId/enable', async (c) => {
    const denied = await requirePermission(c, 'settings:write')
    if (denied) return denied
    const auth = getAuth(c)
    if (auth.userId === null) return problem(c, 'auth.role_required')
    const webhookId = c.req.param('webhookId').trim()
    if (!isUuidV4(webhookId)) {
      return validationProblem(c, [{ field: 'webhookId', code: 'validation.invalid_uuid_v4' }])
    }
    const ok = await enableWebhook(pool, auth.siteId, webhookId, {
      userId: auth.userId,
      deviceId: auth.deviceId,
    })
    if (!ok) return problem(c, 'integrations.webhook_not_found')
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  return authed
}
