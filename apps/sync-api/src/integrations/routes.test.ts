/**
 * The integrations HTTP surface against PostgreSQL: API keys, webhook
 * registration, the events feed and the access journal behind each administrative act.
 *
 * Every test opens a facility of its own, with its own administrator, keys, webhooks and events, so
 * no test reads what another one wrote.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  MAX_WEBHOOKS_PER_FACILITY,
  type IntegrationEvent,
  type IntegrationEventsPage,
  type BookingIdentity,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { manageCancel } from '../booking/manage.js'
import { publicBook } from '../booking/service.js'
import { bookableSiteConfig, seedBookableClinician, utcDayAt } from '../test/bookingFixture.js'
import { enrollRateLimiter } from '../runtime/rateLimit.js'
import { bindDeviceToRole, openTestPool, syncAuthHeaders } from '../sync/testHelpers.js'
import { emitIntegrationEvent, listEvents, type EventPage } from './service.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

// Each test enrolls its administrator's workstation, and the enrolment door counts requests per
// client address for the whole process: without a fresh budget, a test would fail by its position.
beforeEach(() => {
  enrollRateLimiter.reset()
})

interface FacilityAdmin {
  siteId: string
  userId: string
  deviceId: string
  token: string
  personSession: string
}

/** A verified facility of its own, with its IT administrator signed in on a workstation. */
async function facilityWithAdmin(): Promise<FacilityAdmin> {
  const admin = {
    siteId: `test-intr-${randomUUID().slice(0, 8)}`,
    userId: randomUUID(),
    deviceId: randomUUID(),
  }
  const session = await bindDeviceToRole(pool, admin.siteId, admin.deviceId, admin.userId, 'ItAdmin')
  return { ...admin, ...session }
}

/** The administrator calls a facility route. */
async function api(
  admin: FacilityAdmin,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return createApp(pool).request(`/api/v1/facility${path}`, {
    method,
    headers: syncAuthHeaders(admin.token, admin.personSession, { 'Content-Type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

/** The facility's access-journal rows for one act on one target. */
async function journal(admin: FacilityAdmin, action: string, targetId: string) {
  const { rows } = await pool.query<{
    user_id: string
    device_id: string
    target_type: string
    reason: string | null
  }>(
    `SELECT user_id, device_id, target_type, reason FROM access_audit
      WHERE site_id = $1 AND action = $2 AND target_id = $3`,
    [admin.siteId, action, targetId],
  )
  return rows
}

/** An external system reads the events feed with an API key. */
async function feed(apiKey: string, query = ''): Promise<Response> {
  return createApp(pool).request(`/api/v1/integrations/events${query}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  })
}

async function readFeed(apiKey: string, query = ''): Promise<IntegrationEventsPage> {
  const res = await feed(apiKey, query)
  expect(res.status).toBe(200)
  return (await res.json()) as IntegrationEventsPage
}

/**
 * A reader following `nextCursor` from the start until a page says there is no more. Bounded, so a
 * feed that never ends fails the test's assertions instead of hanging it.
 */
async function walk(
  readPage: (after: string) => Promise<EventPage>,
): Promise<{ events: IntegrationEvent[]; pages: number; cursor: string }> {
  let page = await readPage('0')
  const events = [...page.events]
  let pages = 1
  while (page.hasMore && pages < 200) {
    page = await readPage(page.nextCursor)
    events.push(...page.events)
    pages++
  }
  return { events, pages, cursor: page.nextCursor }
}

async function mintKey(
  admin: FacilityAdmin,
  name = 'Tableau de bord',
): Promise<{ keyId: string; token: string }> {
  const res = await api(admin, 'POST', '/integrations/keys', { name })
  expect(res.status).toBe(201)
  return (await res.json()) as { keyId: string; token: string }
}

async function lastUsedAt(keyId: string): Promise<Date | null> {
  const { rows } = await pool.query<{ last_used_at: Date | null }>(
    'SELECT last_used_at FROM facility_api_keys WHERE key_id = $1',
    [keyId],
  )
  return rows[0].last_used_at
}

describe('API keys', () => {
  it('mints a key once, journals who did it, and never lists the token again', async () => {
    const admin = await facilityWithAdmin()

    const res = await api(admin, 'POST', '/integrations/keys', { name: 'Entrepôt' })

    expect(res.status).toBe(201)
    const key = (await res.json()) as { keyId: string; token: string }
    expect(key.token).toMatch(/^klf_/)
    expect(await journal(admin, 'integrations.key_created', key.keyId)).toEqual([
      {
        user_id: admin.userId,
        device_id: admin.deviceId,
        target_type: 'ApiKey',
        // The note is sealed like every audit reason, never stored in clear.
        reason: expect.stringMatching(/^v1\.k\d+:/),
      },
    ])
    const listed = (await (await api(admin, 'GET', '/integrations/keys')).json()) as { keys: unknown[] }
    expect(listed.keys).toMatchObject([{ keyId: key.keyId, name: 'Entrepôt', revokedAt: null }])
    expect(JSON.stringify(listed)).not.toContain(key.token)
  })

  it.each([
    ['blank', '   ', 'validation.required'],
    ['longer than 80 characters', 'x'.repeat(81), 'validation.max_length'],
  ])('refuses a key name that is %s', async (_label, name, code) => {
    const admin = await facilityWithAdmin()

    const res = await api(admin, 'POST', '/integrations/keys', { name })

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ errors: [{ field: 'name', code }] })
  })

  it('stops opening the feed with a key once it is revoked', async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    const before = await feed(key.token)

    const revoked = await api(admin, 'DELETE', `/integrations/keys/${key.keyId}`)

    const after = await feed(key.token)
    expect(before.status).toBe(200)
    expect(revoked.status).toBe(200)
    expect(after.status).toBe(401)
    expect(await after.json()).toMatchObject({ code: 'integrations.unknown_key' })
  })

  it('answers a second revocation of a key without error, and journals one revocation', async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)

    const first = await api(admin, 'DELETE', `/integrations/keys/${key.keyId}`)
    const second = await api(admin, 'DELETE', `/integrations/keys/${key.keyId}`)

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(await journal(admin, 'integrations.key_revoked', key.keyId)).toHaveLength(1)
  })

  it('answers integrations.key_not_found for an unknown key — not a webhook code', async () => {
    const admin = await facilityWithAdmin()

    const res = await api(admin, 'DELETE', `/integrations/keys/${randomUUID()}`)

    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'integrations.key_not_found' })
  })

  it('refuses to revoke a key named by a malformed id', async () => {
    const admin = await facilityWithAdmin()

    const res = await api(admin, 'DELETE', '/integrations/keys/not-a-uuid')

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      errors: [{ field: 'keyId', code: 'validation.invalid_uuid_v4' }],
    })
  })

  it('stops serving a key while the facility is suspended', async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    const before = await feed(key.token)

    await pool.query(`UPDATE sites SET status = 'suspended' WHERE id = $1`, [admin.siteId])

    const refused = await feed(key.token)
    expect(before.status).toBe(200)
    expect(refused.status).toBe(401)
    expect(await refused.json()).toMatchObject({ code: 'integrations.unknown_key' })
  })

  it('serves the key again once the suspended facility is reactivated', async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    await pool.query(`UPDATE sites SET status = 'suspended' WHERE id = $1`, [admin.siteId])
    await feed(key.token)

    await pool.query(`UPDATE sites SET status = 'active' WHERE id = $1`, [admin.siteId])

    expect((await feed(key.token)).status).toBe(200)
  })

  it('stops serving a key once the facility is deleted', async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    const before = await feed(key.token)

    // The status a platform delete writes (`deleteSite`).
    await pool.query(`UPDATE sites SET status = 'deleted' WHERE id = $1`, [admin.siteId])

    const refused = await feed(key.token)
    expect(before.status).toBe(200)
    expect(refused.status).toBe(401)
    expect(await refused.json()).toMatchObject({ code: 'integrations.unknown_key' })
  })

  it("does not record a probe with a deleted facility's key as use of the key", async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    await feed(key.token)
    const lastUse = await lastUsedAt(key.keyId)
    await pool.query(`UPDATE sites SET status = 'deleted' WHERE id = $1`, [admin.siteId])

    await feed(key.token)

    expect(lastUse).toBeInstanceOf(Date)
    expect(await lastUsedAt(key.keyId)).toEqual(lastUse)
  })

  it("keeps facility_api_keys out of the tenant role's reach", async () => {
    const { rows } = await pool.query<{ s: boolean; i: boolean; u: boolean }>(
      `SELECT has_table_privilege('kenelafia_app', 'facility_api_keys', 'SELECT') AS s,
              has_table_privilege('kenelafia_app', 'facility_api_keys', 'INSERT') AS i,
              has_table_privilege('kenelafia_app', 'facility_api_keys', 'UPDATE') AS u`,
    )

    expect(rows[0]).toEqual({ s: false, i: false, u: false })
  })
})

describe('events feed', () => {
  /** Events inserted directly, all stamped with the SAME instant. */
  async function seedSameInstant(siteId: string, n: number): Promise<string[]> {
    const at = new Date('2026-10-01T09:00:00.000Z')
    const ids = Array.from({ length: n }, () => randomUUID())
    for (const id of ids) {
      await pool.query(
        `INSERT INTO facility_outbound_events (site_id, event_id, kind, payload, created_at)
         VALUES ($1, $2, 'booking.imported', $3, $4)`,
        [siteId, id, JSON.stringify({ bookingId: randomUUID() }), at],
      )
    }
    return ids
  }

  /** Events with the sequence numbers given, inserted largest first; maps each event to its number. */
  async function seedNumbered(siteId: string, numbers: string[]): Promise<Map<string, string>> {
    const byEvent = new Map<string, string>()
    for (const n of [...numbers].reverse()) {
      const eventId = randomUUID()
      byEvent.set(eventId, n)
      await pool.query(
        `INSERT INTO facility_outbound_events (seq, site_id, event_id, kind, payload)
         OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, 'booking.imported', '{}')`,
        [n, siteId, eventId],
      )
    }
    return byEvent
  }

  /**
   * A patient books tomorrow morning with the administrator, the facility's only clinician, who
   * receives every day on the facility's UTC clock. Returns the booking's manage link token.
   */
  async function patientBooks(admin: FacilityAdmin, patient: BookingIdentity): Promise<string> {
    await pool.query(
      `UPDATE sites SET config = COALESCE(config, '{}'::jsonb) || $2::jsonb WHERE id = $1`,
      [admin.siteId, JSON.stringify(bookableSiteConfig())],
    )
    const motiveId = await seedBookableClinician(pool, admin.siteId, admin.userId)
    const booked = await publicBook(pool, admin.siteId, {
      motiveId,
      start: utcDayAt(1, '09:00'),
      returning: false,
      smsReminders: false,
      identity: patient,
    })
    if (!booked.ok) throw new Error(`the booking was refused: ${booked.code}`)
    return booked.body.manageToken
  }

  it('serves every event once, in order, when they share one timestamp across page boundaries', async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    const seeded = await seedSameInstant(admin.siteId, 7)

    const whole = await readFeed(key.token, '?limit=200')
    const walked = await walk((after) => readFeed(key.token, `?after=${after}&limit=2`))

    expect(whole.events.map((e) => e.eventId)).toEqual(seeded)
    expect(walked.events.map((e) => e.eventId)).toEqual(seeded)
    expect(walked.pages).toBe(4)
    // A drained feed still hands back a cursor to store: the one after the last event.
    expect(walked.cursor).toBe(whole.nextCursor)
  })

  it('orders the cursor as a number, not as text, across digit boundaries', async () => {
    // Sorting the cursor as TEXT would put "100" before "99" and end the walk early at every 9→10
    // boundary. Explicit numbers put the boundaries inside one short walk.
    const siteId = `test-intr-seq-${randomUUID().slice(0, 8)}`
    await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'Seq', 'SEQ')`, [siteId])
    const numbers = ['8', '9', '10', '11', '99', '100', '101', '999', '1000']
    const byEvent = await seedNumbered(siteId, numbers)

    const walked = await walk((after) => listEvents(pool, siteId, { after, limit: 2 }))

    expect(walked.events.map((e) => byEvent.get(e.eventId))).toEqual(numbers)
  })

  it('numbers concurrent emissions so that a walk misses none of them', async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    const bookingIds = Array.from({ length: 25 }, () => randomUUID())

    await Promise.all(
      bookingIds.map((bookingId) =>
        emitIntegrationEvent(pool, admin.siteId, 'booking.imported', { bookingId }),
      ),
    )

    const walked = await walk((after) => readFeed(key.token, `?after=${after}&limit=4`))
    expect(walked.events.map((e) => e.data.bookingId).sort()).toEqual([...bookingIds].sort())
  })

  it('echoes the cursor on a page past the last event', async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    await emitIntegrationEvent(pool, admin.siteId, 'booking.imported', { bookingId: randomUUID() })
    const head = await readFeed(key.token, '?limit=200')

    const empty = await readFeed(key.token, `?after=${head.nextCursor}`)

    expect(head.events).toHaveLength(1)
    expect(empty).toMatchObject({ events: [], nextCursor: head.nextCursor, hasMore: false })
  })

  it.each([
    ['?after=-1', 'after', 'validation.invalid_format'],
    ['?after=abc', 'after', 'validation.invalid_format'],
    ['?after=01', 'after', 'validation.invalid_format'],
    ['?limit=0', 'limit', 'validation.invalid_integer'],
    ['?limit=201', 'limit', 'validation.max_value'],
    ['?limit=x', 'limit', 'validation.invalid_integer'],
  ])('refuses the malformed feed query %s', async (query, field, code) => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)

    const res = await feed(key.token, query)

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'validation.failed', errors: [{ field, code }] })
  })

  it("carries ids and times only — none of the patient's identity — in a booking's events", async () => {
    const admin = await facilityWithAdmin()
    const key = await mintKey(admin)
    const patient: BookingIdentity = {
      family: 'Traoré',
      given: 'Awa',
      phone: '+00 20 21 00 07',
      birthDate: '1991-05-05',
      gender: 'female',
      reason: 'Contrôle',
    }
    const token = await patientBooks(admin, patient)
    expect((await manageCancel(pool, token)).ok).toBe(true)

    const page = await readFeed(key.token, '?limit=200')

    expect(page.events.map((e) => e.kind)).toEqual(['booking.created', 'booking.cancelled'])
    const data = JSON.stringify(page.events.map((e) => e.data))
    expect(data.toLowerCase()).not.toMatch(/family|given|phone|birth|reason/)
    expect(data).not.toContain('Contrôle')
    expect(data).not.toContain(patient.family)
    expect(data).not.toContain(patient.phone)
    expect(data).not.toContain(patient.birthDate)
  })
})

describe('webhooks', () => {
  // Loopback receivers only — the switch production refuses (egress.ts).
  beforeEach(() => {
    vi.stubEnv('WEBHOOK_DEV_ALLOW_LOOPBACK', 'true')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const EVENTS = ['booking.created', 'subject.erased']

  async function registerWebhook(
    admin: FacilityAdmin,
    url = 'http://127.0.0.1:9/hook-registration',
  ): Promise<{ webhookId: string; secret: string }> {
    const res = await api(admin, 'POST', '/integrations/webhooks', { url, events: EVENTS })
    expect(res.status).toBe(201)
    return (await res.json()) as { webhookId: string; secret: string }
  }

  /** As many webhooks as the facility may hold, each to a receiver of its own. */
  async function registerUpToTheLimit(admin: FacilityAdmin): Promise<void> {
    for (let i = 0; i < MAX_WEBHOOKS_PER_FACILITY; i++) {
      await registerWebhook(admin, `http://127.0.0.1:9/cap-${i}`)
    }
  }

  it('registers a receiver, hands its secret back once, and journals the destination', async () => {
    const admin = await facilityWithAdmin()

    const res = await api(admin, 'POST', '/integrations/webhooks', {
      url: 'http://127.0.0.1:9/hook-registration',
      events: EVENTS,
    })

    expect(res.status).toBe(201)
    const created = (await res.json()) as { webhookId: string; secret: string; events: string[] }
    expect(created.secret).toMatch(/^whsec_/)
    expect(created.events).toEqual(EVENTS)
    expect(await journal(admin, 'integrations.webhook_created', created.webhookId)).toHaveLength(1)
  })

  it('lists a registered webhook, enabled and never delivered, without its secret', async () => {
    const admin = await facilityWithAdmin()
    const created = await registerWebhook(admin)

    const listed = (await (await api(admin, 'GET', '/integrations/webhooks')).json()) as {
      webhooks: unknown[]
    }

    expect(listed.webhooks).toMatchObject([
      {
        webhookId: created.webhookId,
        events: EVENTS,
        enabled: true,
        disabledAt: null,
        delivery: {
          lastAttemptAt: null,
          lastSuccessAt: null,
          lastStatus: null,
          lastError: null,
          consecutiveFailures: 0,
        },
      },
    ])
    expect(JSON.stringify(listed)).not.toContain(created.secret)
  })

  it('seals the webhook secret at rest', async () => {
    const admin = await facilityWithAdmin()

    const created = await registerWebhook(admin)

    const stored = await pool.query<{ secret_enc: string }>(
      'SELECT secret_enc FROM facility_webhooks WHERE webhook_id = $1',
      [created.webhookId],
    )
    expect(stored.rows[0].secret_enc).not.toContain(created.secret)
  })

  it('deletes a webhook and journals the deletion', async () => {
    const admin = await facilityWithAdmin()
    const created = await registerWebhook(admin)

    const res = await api(admin, 'DELETE', `/integrations/webhooks/${created.webhookId}`)

    expect(res.status).toBe(200)
    expect(await journal(admin, 'integrations.webhook_deleted', created.webhookId)).toHaveLength(1)
    const listed = (await (await api(admin, 'GET', '/integrations/webhooks')).json()) as {
      webhooks: unknown[]
    }
    expect(listed.webhooks).toEqual([])
  })

  it.each([
    'https://10.0.0.5/hook',
    'https://169.254.169.254/latest/meta-data/',
    'https://sync-api/hook',
    'https://rustfs:9000/hook',
    'https://[fd00::1]/hook',
    'http://8.8.8.8/hook',
    'http://192.168.1.10/hook',
  ])('refuses the internal or cleartext destination %s', async (url) => {
    const admin = await facilityWithAdmin()

    const res = await api(admin, 'POST', '/integrations/webhooks', { url, events: ['booking.created'] })

    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'integrations.webhook_url_refused' })
  })

  it.each([
    [
      'a malformed URL',
      { url: 'not a url', events: ['booking.created'] },
      'url',
      'validation.invalid_format',
    ],
    ['no URL', { url: '', events: ['booking.created'] }, 'url', 'validation.required'],
    ['no events', { url: 'http://127.0.0.1:9/x', events: [] }, 'events', 'validation.required'],
    [
      'an unknown event kind',
      { url: 'http://127.0.0.1:9/x', events: ['patient.named'] },
      'events',
      'validation.unknown_value',
    ],
  ])('reports %s as a field error', async (_label, body, field, code) => {
    const admin = await facilityWithAdmin()

    const res = await api(admin, 'POST', '/integrations/webhooks', body)

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ errors: [{ field, code }] })
  })

  it.each([
    ['delete', 'DELETE', ''],
    ['re-enable', 'POST', '/enable'],
  ])('answers webhook_not_found to a %s of an unknown webhook', async (_label, method, suffix) => {
    const admin = await facilityWithAdmin()

    const res = await api(admin, method, `/integrations/webhooks/${randomUUID()}${suffix}`)

    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'integrations.webhook_not_found' })
  })

  it(`stops at ${MAX_WEBHOOKS_PER_FACILITY} webhooks per facility`, async () => {
    const admin = await facilityWithAdmin()
    await registerUpToTheLimit(admin)

    const over = await api(admin, 'POST', '/integrations/webhooks', {
      url: 'http://127.0.0.1:9/one-too-many',
      events: ['booking.created'],
    })

    expect(over.status).toBe(409)
    expect(await over.json()).toMatchObject({ code: 'integrations.webhook_limit_reached' })
  })

  it('refuses loopback once the development switch is off', async () => {
    const admin = await facilityWithAdmin()
    vi.stubEnv('WEBHOOK_DEV_ALLOW_LOOPBACK', undefined)

    const res = await api(admin, 'POST', '/integrations/webhooks', {
      url: 'http://127.0.0.1:9/hook',
      events: ['booking.created'],
    })

    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'integrations.webhook_url_refused' })
  })
})
