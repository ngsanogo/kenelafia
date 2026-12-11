import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type pg from 'pg'
import { createApp } from '../app.js'
import { encryptPayload, singleKeyring } from '../crypto/payloadCrypto.js'
import { verifyWebhookSignature } from './signature.js'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders } from '../sync/testHelpers.js'

/** Same secret `bootSyncApiFixture` installs as `SYNC_PAYLOAD_SECRET`. */
const KEYRING = singleKeyring('test-payload-secret-min32-characters!!')

describe('facility integrations', () => {
  let pool: pg.Pool
  const siteId = `test-int-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''

  const savedSwitch = process.env.WEBHOOK_DEV_ALLOW_LOOPBACK

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    const admin = await bindDeviceToRole(
      pool,
      siteId,
      randomUUID(),
      '00000000-0000-4000-8000-0000000000f9',
      'ItAdmin',
    )
    token = admin.token
    personSession = admin.personSession
    // Loopback receivers only — the switch production refuses (egress.ts).
    process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = 'true'
  })

  afterAll(async () => {
    if (savedSwitch === undefined) delete process.env.WEBHOOK_DEV_ALLOW_LOOPBACK
    else process.env.WEBHOOK_DEV_ALLOW_LOOPBACK = savedSwitch
    await pool?.end()
  })

  it('mints an API key once and lists events without chart fields', async () => {
    const app = createApp(pool)
    const created = await app.request('/api/v1/facility/integrations/keys', {
      method: 'POST',
      headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'warehouse' }),
    })
    expect(created.status).toBe(201)
    const key = (await created.json()) as { token: string; keyId: string }
    expect(key.token.startsWith('klf_')).toBe(true)

    const listed = await app.request('/api/v1/integrations/events', {
      headers: { Authorization: `Bearer ${key.token}` },
    })
    expect(listed.status).toBe(200)
    const body = (await listed.json()) as { events: { kind: string; data: Record<string, string> }[] }
    expect(Array.isArray(body.events)).toBe(true)
    for (const event of body.events) {
      const blob = JSON.stringify(event.data).toLowerCase()
      expect(blob).not.toMatch(/familyname|phone|givenname/)
    }
  })

  it('refuses a garbage bearer', async () => {
    const res = await createApp(pool).request('/api/v1/integrations/events', {
      headers: { Authorization: 'Bearer not-a-key' },
    })
    expect(res.status).toBe(401)
  })

  it('opens and refuses a medical-record access request, with an event only on open', async () => {
    const app = createApp(pool)
    const patientId = randomUUID()
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
       VALUES ($1, $2, 'Patient', $3, 1, '0000000300:0000:dev', $4)`,
      [
        patientId,
        siteId,
        JSON.stringify(
          encryptPayload(singleKeyring('test-payload-secret-min32-characters!!'), siteId, {
            id: patientId,
            readableId: 'CSK-INT001',
          }),
        ),
        patientId,
      ],
    )
    const opened = await app.request('/api/v1/facility/subject-requests', {
      method: 'POST',
      headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ kind: 'access', patientId }),
    })
    expect(opened.status).toBe(201)
    const { request } = (await opened.json()) as {
      request: { requestId: string; kind: string; status: string }
    }
    expect(request.kind).toBe('access')
    expect(request.status).toBe('received')
    const refused = await app.request(`/api/v1/facility/subject-requests/${request.requestId}/refuse`, {
      method: 'POST',
      headers: syncAuthHeaders(token, personSession),
    })
    expect(refused.status).toBe(200)
    const { rows } = await pool.query<{ kind: string }>(
      `SELECT kind FROM facility_outbound_events WHERE site_id = $1 AND payload->>'requestId' = $2`,
      [siteId, request.requestId],
    )
    // Ids and kinds only, and only the transitions that happened: opened, never fulfilled.
    expect(rows.map((row) => row.kind)).toEqual(['subject_request.opened'])
  })

  it('signs and delivers a subject-request event to a subscribed webhook, ids only, then forgets the hook', async () => {
    const app = createApp(pool)
    const headers = syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' })
    const received: { body: string; timestamp: string; signature: string; kind: string }[] = []
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
      req.on('end', () => {
        received.push({
          body,
          timestamp: String(req.headers['x-kenelafia-timestamp'] ?? ''),
          signature: String(req.headers['x-kenelafia-signature'] ?? ''),
          kind: String(req.headers['x-kenelafia-event'] ?? ''),
        })
        res.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as AddressInfo).port
      const refused = await app.request('/api/v1/facility/integrations/webhooks', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: 'http://example.org/hook', events: ['subject_request.opened'] }),
      })
      // A well-formed URL the egress policy refuses (cleartext, off this machine): 422, not 400.
      expect(refused.status).toBe(422)

      const created = await app.request('/api/v1/facility/integrations/webhooks', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          url: `http://127.0.0.1:${port}/hook`,
          events: ['subject_request.opened'],
        }),
      })
      expect(created.status).toBe(201)
      const hook = (await created.json()) as { webhookId: string; secret: string }

      const listed = (await (
        await app.request('/api/v1/facility/integrations/webhooks', { headers })
      ).json()) as { webhooks: { webhookId: string; events: string[] }[] }
      expect(listed.webhooks.map((row) => row.webhookId)).toContain(hook.webhookId)

      const patientId = randomUUID()
      await pool.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
         VALUES ($1, $2, 'Patient', $3, 1, '0000000300:0000:dev', $4)`,
        [
          patientId,
          siteId,
          JSON.stringify(
            encryptPayload(singleKeyring('test-payload-secret-min32-characters!!'), siteId, {
              id: patientId,
              readableId: 'CSK-INT002',
              family: 'Synthetic',
            }),
          ),
          patientId,
        ],
      )
      const opened = await app.request('/api/v1/facility/subject-requests', {
        method: 'POST',
        headers,
        body: JSON.stringify({ kind: 'erasure', patientId }),
      })
      expect(opened.status).toBe(201)

      await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 5000 })
      const [delivery] = received
      expect(delivery.kind).toBe('subject_request.opened')
      // `v1=` over `<timestamp>.<body>`: the signature binds the time of the attempt.
      expect(
        verifyWebhookSignature({
          secret: hook.secret,
          body: delivery.body,
          signatureHeader: delivery.signature,
          timestampHeader: delivery.timestamp,
          now: new Date(),
        }),
      ).toBe(true)
      // An id and a kind: no record number, no name, no patient id.
      expect(delivery.body).not.toMatch(/CSK-INT002|Synthetic/)
      expect(delivery.body).not.toContain(patientId)

      const removed = await app.request(`/api/v1/facility/integrations/webhooks/${hook.webhookId}`, {
        method: 'DELETE',
        headers,
      })
      expect(removed.status).toBe(200)
      const gone = await app.request(`/api/v1/facility/integrations/webhooks/${hook.webhookId}`, {
        method: 'DELETE',
        headers,
      })
      expect(gone.status).toBe(404)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('returns the stored record when an access request is honoured, and refuses a second honour', async () => {
    const patientId = randomUUID()
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
       VALUES ($1, $2, 'Patient', $3, 1, '000000000000001:00001:rights', $4)`,
      [
        patientId,
        siteId,
        JSON.stringify(
          encryptPayload(KEYRING, siteId, { id: patientId, kind: 'Patient', marker: 'portable-copy' }),
        ),
        patientId,
      ],
    )
    const app = createApp(pool)
    const headers = syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' })
    const opened = await app.request('/api/v1/facility/subject-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'access', patientId }),
    })
    expect(opened.status).toBe(201)
    const {
      request: { requestId },
    } = (await opened.json()) as { request: { requestId: string } }

    const fulfilled = await app.request(`/api/v1/facility/subject-requests/${requestId}/fulfill`, {
      method: 'POST',
      headers,
      body: '{}',
    })
    expect(fulfilled.status).toBe(200)
    const body = (await fulfilled.json()) as {
      complete: boolean
      request: { status: string }
      access: { entities: { payload: { marker?: string } }[] }
    }
    // Honoured only because the copy was whole: every row read, nothing left behind.
    expect(body.complete).toBe(true)
    expect(body.request.status).toBe('fulfilled')
    expect(body.access.entities.some((entity) => entity.payload.marker === 'portable-copy')).toBe(true)

    const again = await app.request(`/api/v1/facility/subject-requests/${requestId}/fulfill`, {
      method: 'POST',
      headers,
      body: '{}',
    })
    expect(again.status).toBe(409)
    expect(((await again.json()) as { code: string }).code).toBe('subject.request_not_open')
  })

  it('leaves an account deletion to the person, and an unknown request cannot be honoured', async () => {
    const app = createApp(pool)
    const headers = syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' })
    // The account belongs to the person: staff do not file its deletion for them. The
    // person files it from My account.
    const opened = await app.request('/api/v1/facility/subject-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind: 'account_deletion' }),
    })
    expect(opened.status).toBe(403)
    expect(((await opened.json()) as { code: string }).code).toBe(
      'subject.account_deletion_patient_only',
    )

    const missing = await app.request(`/api/v1/facility/subject-requests/${randomUUID()}/fulfill`, {
      method: 'POST',
      headers,
      body: '{}',
    })
    expect(missing.status).toBe(404)
    expect(((await missing.json()) as { code: string }).code).toBe('subject.request_not_found')
  })
})
