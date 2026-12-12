/**
 * Webhook delivery, event emission and retention against PostgreSQL and a real receiver on
 * 127.0.0.1.
 *
 * The receiver is reachable only because `WEBHOOK_DEV_ALLOW_LOOPBACK=true` is set for this file —
 * the development switch production refuses at boot. Requires PostgreSQL; a run that finishes in
 * a few milliseconds means nothing ran.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type pg from 'pg'
import type { IntegrationEvent } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { BACKGROUND_JOBS } from '../jobs/backgroundJobDefinitions.js'
import { publicBook } from '../booking/service.js'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders } from '../sync/testHelpers.js'
import { bookableSiteConfig, seedBookableClinician, utcDayAt } from '../test/bookingFixture.js'
import { deliverEventToWebhooks, drainWebhookDeliveries, type DeliveryOptions } from './delivery.js'
import { emitIntegrationEvent, listEvents } from './service.js'
import { verifyWebhookSignature } from './signature.js'
import { OUTBOUND_EVENT_RETENTION_DAYS } from './retention.js'

interface Hit {
  path: string
  headers: IncomingHttpHeaders
  body: string
}

describe('webhook delivery', () => {
  let pool: pg.Pool
  const siteId = `test-intd-${Date.now()}-${randomUUID().slice(0, 8)}`
  const bookingSite = `test-intd-book-${randomUUID().slice(0, 8)}`
  const adminDevice = randomUUID()
  const adminUser = '00000000-0000-4000-8000-0000000000f7'
  let token = ''
  let personSession = ''
  const savedSwitch = process.env.WEBHOOK_DEV_ALLOW_LOOPBACK

  /** Status codes the receiver answers, in order; once exhausted it answers 200. */
  let answers: number[] = []
  const hits: Hit[] = []
  let server: Server
  let port = 0

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId: randomUUID() })
    pool = boot.pool
    const admin = await bindDeviceToRole(pool, siteId, adminDevice, adminUser, 'ItAdmin')
    token = admin.token
    personSession = admin.personSession
    process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = 'true'

    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
      req.on('end', () => {
        hits.push({ path: req.url ?? '', headers: req.headers, body })
        const status = answers.shift() ?? 200
        res.statusCode = status
        if (status >= 300 && status < 400)
          res.setHeader('Location', `http://127.0.0.1:${port}/elsewhere`)
        res.end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })

  afterAll(async () => {
    await drainWebhookDeliveries()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (savedSwitch === undefined) delete process.env.WEBHOOK_DEV_ALLOW_LOOPBACK
    else process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = savedSwitch
    await pool?.end()
  })

  afterEach(async () => {
    await drainWebhookDeliveries()
    answers = []
    hits.length = 0
    await pool.query('DELETE FROM facility_webhooks WHERE site_id = $1', [siteId])
  })

  /** Fast retries, same policy as production otherwise. */
  function fast(overrides: Partial<DeliveryOptions> = {}): DeliveryOptions {
    return {
      retryDelaysMs: [20, 20],
      timeoutMs: 2_000,
      policy: { allowLoopback: true },
      resolve: () => Promise.reject(new Error('no DNS in this test')),
      disableAfter: 5,
      ...overrides,
    }
  }

  async function api(method: string, path: string, body?: unknown): Promise<Response> {
    return createApp(pool).request(`/api/v1/facility${path}`, {
      method,
      headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }

  async function register(
    events: string[] = ['booking.imported'],
  ): Promise<{ webhookId: string; secret: string }> {
    const res = await api('POST', '/integrations/webhooks', {
      url: `http://127.0.0.1:${port}/hook`,
      events,
    })
    expect(res.status).toBe(201)
    return (await res.json()) as { webhookId: string; secret: string }
  }

  async function health(webhookId: string) {
    const res = await api('GET', '/integrations/webhooks')
    const body = (await res.json()) as {
      webhooks: {
        webhookId: string
        enabled: boolean
        disabledAt: string | null
        delivery: {
          lastAttemptAt: string | null
          lastSuccessAt: string | null
          lastStatus: number | null
          lastError: string | null
          consecutiveFailures: number
        }
      }[]
    }
    const hook = body.webhooks.find((w) => w.webhookId === webhookId)
    if (!hook) throw new Error('webhook not listed')
    return hook
  }

  function anEvent(kind: IntegrationEvent['kind'] = 'booking.imported'): IntegrationEvent {
    return {
      eventId: randomUUID(),
      kind,
      siteId,
      at: new Date().toISOString(),
      data: { bookingId: randomUUID() },
    }
  }

  it('records the event, delivers it signed with a timestamp the receiver can verify', async () => {
    const hook = await register()
    const bookingId = randomUUID()
    await emitIntegrationEvent(pool, siteId, 'booking.imported', { bookingId })
    await drainWebhookDeliveries()

    expect(hits).toHaveLength(1)
    const hit = hits[0]
    expect(hit.headers['x-kenelafia-event']).toBe('booking.imported')
    expect(
      verifyWebhookSignature({
        secret: hook.secret,
        body: hit.body,
        signatureHeader: hit.headers['x-kenelafia-signature'] as string,
        timestampHeader: hit.headers['x-kenelafia-timestamp'] as string,
        now: new Date(),
      }),
    ).toBe(true)
    const delivered = JSON.parse(hit.body) as IntegrationEvent
    expect(delivered.data).toEqual({ bookingId })
    expect(hit.headers['x-kenelafia-event-id']).toBe(delivered.eventId)

    const state = await health(hook.webhookId)
    expect(state.delivery).toMatchObject({ lastStatus: 200, lastError: null, consecutiveFailures: 0 })
    expect(state.delivery.lastSuccessAt).not.toBeNull()
  })

  it('does not call a webhook for a kind it did not subscribe to', async () => {
    await register(['subject.erased'])
    await deliverEventToWebhooks(pool, siteId, anEvent('booking.imported'), fast())
    expect(hits).toHaveLength(0)
  })

  it('retries a failing receiver, then records the failed delivery with its status', async () => {
    const hook = await register()
    answers = [500, 502, 503]
    const event = anEvent()
    const [result] = await deliverEventToWebhooks(pool, siteId, event, fast())
    expect(result).toMatchObject({ delivered: false, attempts: 3, disabled: false })
    expect(hits).toHaveLength(3)
    // One event, one id, on every attempt — the receiver's de-duplication key.
    expect(new Set(hits.map((h) => h.headers['x-kenelafia-event-id']))).toEqual(new Set([event.eventId]))

    const state = await health(hook.webhookId)
    expect(state.enabled).toBe(true)
    expect(state.delivery).toMatchObject({
      lastStatus: 503,
      lastError: 'http_status',
      lastSuccessAt: null,
      consecutiveFailures: 1,
    })
  })

  it('stops at the first success and clears the failure count', async () => {
    const hook = await register()
    answers = [503]
    await deliverEventToWebhooks(pool, siteId, anEvent(), fast({ retryDelaysMs: [] }))
    expect((await health(hook.webhookId)).delivery.consecutiveFailures).toBe(1)

    answers = [503, 200]
    const [result] = await deliverEventToWebhooks(pool, siteId, anEvent(), fast())
    expect(result).toMatchObject({ delivered: true, attempts: 2 })
    expect((await health(hook.webhookId)).delivery).toMatchObject({
      lastStatus: 200,
      lastError: null,
      consecutiveFailures: 0,
    })
  })

  it('does not retry a redirect, and never follows it', async () => {
    const hook = await register()
    answers = [302]
    const [result] = await deliverEventToWebhooks(pool, siteId, anEvent(), fast())
    expect(result).toMatchObject({ delivered: false, attempts: 1 })
    expect(hits.map((h) => h.path)).toEqual(['/hook'])
    expect((await health(hook.webhookId)).delivery).toMatchObject({
      lastStatus: 302,
      lastError: 'redirect',
    })
  })

  it('switches a webhook off after five failed deliveries, then an administrator turns it back on', async () => {
    const hook = await register()
    const once = fast({ retryDelaysMs: [] })
    for (let i = 1; i <= 5; i++) {
      answers = [500]
      const [result] = await deliverEventToWebhooks(pool, siteId, anEvent(), once)
      expect(result.disabled).toBe(i === 5)
    }
    const off = await health(hook.webhookId)
    expect(off.enabled).toBe(false)
    expect(off.disabledAt).not.toBeNull()
    expect(off.delivery.consecutiveFailures).toBe(5)

    // Off means off: the next event reaches nobody.
    const before = hits.length
    expect(await deliverEventToWebhooks(pool, siteId, anEvent(), once)).toEqual([])
    expect(hits.length).toBe(before)

    const enabled = await api('POST', `/integrations/webhooks/${hook.webhookId}/enable`)
    expect(enabled.status).toBe(200)
    const on = await health(hook.webhookId)
    expect(on).toMatchObject({ enabled: true, disabledAt: null })
    expect(on.delivery.consecutiveFailures).toBe(0)
    const journal = await pool.query(
      `SELECT 1 FROM access_audit WHERE site_id = $1 AND action = 'integrations.webhook_enabled' AND target_id = $2`,
      [siteId, hook.webhookId],
    )
    expect(journal.rowCount).toBe(1)
  })

  it('gives no further attempt to a webhook deleted while a retry was waiting', async () => {
    const hook = await register()
    answers = [500, 500, 500]
    const run = deliverEventToWebhooks(pool, siteId, anEvent(), fast({ retryDelaysMs: [300, 300] }))
    await vi.waitFor(() => expect(hits.length).toBe(1))
    expect((await api('DELETE', `/integrations/webhooks/${hook.webhookId}`)).status).toBe(200)
    const [result] = await run
    expect(result.attempts).toBeLessThanOrEqual(2)
    expect(hits.length).toBeLessThanOrEqual(2)
  })

  describe('emission is never fatal', () => {
    it('resolves, and logs, when the event cannot be stored', async () => {
      // No such site: the foreign key refuses the insert.
      await expect(
        emitIntegrationEvent(pool, `missing-${randomUUID()}`, 'booking.imported', { bookingId: 'x' }),
      ).resolves.toBeUndefined()
    })

    it('a public booking still succeeds, and nothing escapes as an unhandled rejection, when its event cannot be recorded', async () => {
      const practitionerId = randomUUID()
      await pool.query(
        // Verified: an unverified facility's public door is closed, which would refuse the
        // booking before its event is ever emitted.
        `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
         VALUES ($1, 'Cabinet Évènement', 'EVT', 'active', now(), $2::jsonb)`,
        [bookingSite, JSON.stringify(bookableSiteConfig())],
      )
      await pool.query(
        `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
         VALUES ($1, $2, 'medecin', 'Dr Test', 'Physician', '{}')`,
        [bookingSite, practitionerId],
      )
      const motiveId = await seedBookableClinician(pool, bookingSite, practitionerId)

      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      try {
        const result = await publicBook(failingOn(pool, /facility_outbound_events/), bookingSite, {
          motiveId,
          start: utcDayAt(1, '09:00'),
          returning: false,
          smsReminders: false,
          identity: { family: 'Test', given: 'Awa', phone: '+00 20 21 00 09' },
        })
        expect(result.ok).toBe(true)
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(unhandled).not.toHaveBeenCalled()
      } finally {
        process.off('unhandledRejection', unhandled)
      }
      const stored = await pool.query('SELECT 1 FROM online_bookings WHERE site_id = $1', [bookingSite])
      expect(stored.rowCount).toBe(1)
      const events = await pool.query('SELECT 1 FROM facility_outbound_events WHERE site_id = $1', [
        bookingSite,
      ])
      expect(events.rowCount).toBe(0)
    })
  })

  it('announces an honoured erasure on the feed once, with the patient id and nothing else', async () => {
    const patientId = randomUUID()
    const payload = encryptPayload(requirePayloadKeyring(), siteId, {
      id: patientId,
      del: 0,
      version: 1,
      updatedAtHlc: '0000000300:0000:dev',
      family: 'Erased-Name',
    })
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
       VALUES ($1, $2, 'Patient', $3, 1, '0000000300:0000:dev', $4)`,
      [patientId, siteId, JSON.stringify(payload), patientId],
    )
    // The one door: register the erasure, then honour it.
    const opened = await api('POST', '/subject-requests', { kind: 'erasure', patientId })
    expect(opened.status).toBe(201)
    const { request } = (await opened.json()) as { request: { requestId: string } }
    const res = await api('POST', `/subject-requests/${request.requestId}/fulfill`, {})
    expect(res.status).toBe(200)
    expect(((await res.json()) as { complete: boolean }).complete).toBe(true)

    const page = await listEvents(pool, siteId, { after: '0', limit: 200 })
    const erased = page.events.filter((e) => e.kind === 'subject.erased')
    expect(erased.map((e) => e.data)).toEqual([{ patientId }])
    expect(JSON.stringify(erased)).not.toContain('Erased-Name')
  })

  it(`purges events older than ${OUTBOUND_EVENT_RETENTION_DAYS} days through the background job`, async () => {
    const old = randomUUID()
    const recent = randomUUID()
    await pool.query(
      `INSERT INTO facility_outbound_events (site_id, event_id, kind, payload, created_at)
       VALUES ($1, $2, 'booking.imported', '{}', now() - make_interval(days => $4)),
              ($1, $3, 'booking.imported', '{}', now() - interval '1 day')`,
      [siteId, old, recent, OUTBOUND_EVENT_RETENTION_DAYS + 1],
    )
    const job = BACKGROUND_JOBS.find((j) => j.name === 'integration-event-purge')
    if (!job) throw new Error('integration-event-purge is not registered')
    const purged = await job.run(pool, new Date())
    expect(purged).toBeGreaterThanOrEqual(1)
    const left = await withTenant(pool, siteId, (client) =>
      client.query<{ event_id: string }>(
        'SELECT event_id FROM facility_outbound_events WHERE site_id = $1 AND event_id = ANY($2::uuid[])',
        [siteId, [old, recent]],
      ),
    )
    expect(left.rows.map((r) => r.event_id)).toEqual([recent])
  })
})

/**
 * A pool whose statements matching `pattern` fail like a dropped connection would — on pooled
 * clients (`withTenant`) and on `pool.query` alike. Everything else reaches the real database.
 */
function failingOn(pool: pg.Pool, pattern: RegExp): pg.Pool {
  const fail = () =>
    Promise.reject(Object.assign(new Error('simulated database outage'), { code: '57P01' }))
  const sqlOf = (text: unknown): string =>
    typeof text === 'string' ? text : ((text as { text?: string } | null)?.text ?? '')
  const wrapQuery =
    (target: { query: (...args: unknown[]) => unknown }) =>
    (text: unknown, ...rest: unknown[]) =>
      pattern.test(sqlOf(text)) ? fail() : target.query(text, ...rest)

  return new Proxy(pool, {
    get(target, prop) {
      if (prop === 'query') return wrapQuery(target)
      if (prop === 'connect') {
        return async () => {
          const client = await target.connect()
          return new Proxy(client, {
            get(c, p) {
              if (p === 'query') return wrapQuery(c)
              const value: unknown = Reflect.get(c, p, c)
              return typeof value === 'function'
                ? (value as (...a: unknown[]) => unknown).bind(c)
                : value
            },
          })
        }
      }
      const value: unknown = Reflect.get(target, prop, target)
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
    },
  })
}
