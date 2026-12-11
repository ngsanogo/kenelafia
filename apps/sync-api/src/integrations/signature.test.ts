import { describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import type { IntegrationEvent } from '@kenelafia/api-contract'
import { signWebhookPayload, verifyWebhookSignature, webhookDeliveryHeaders } from './signature.js'

const SECRET = 'whsec_test-secret'
const BODY = '{"eventId":"e1","kind":"booking.created"}'
const EVENT: IntegrationEvent = {
  eventId: '6f1c2f0e-8b7a-4c55-9d1e-0a6f0b3e9a11',
  kind: 'booking.created',
  siteId: 'site-a',
  at: '2026-10-05T08:00:00.000Z',
  data: { bookingId: 'b1' },
}

describe('signWebhookPayload', () => {
  it('is HMAC-SHA256 over "<timestamp>.<body>", versioned v1', () => {
    const expected = createHmac('sha256', SECRET).update(`1791187200.${BODY}`).digest('hex')
    expect(signWebhookPayload(SECRET, 1791187200, BODY)).toBe(`v1=${expected}`)
  })

  it('binds the timestamp: the same body at another second signs differently', () => {
    expect(signWebhookPayload(SECRET, 1791187200, BODY)).not.toBe(
      signWebhookPayload(SECRET, 1791187201, BODY),
    )
  })
})

describe('webhookDeliveryHeaders', () => {
  it('sends the timestamp it signed, the event kind and the event id', () => {
    const now = new Date('2026-10-05T08:00:00.000Z')
    const headers = webhookDeliveryHeaders(SECRET, EVENT, BODY, now)
    expect(headers['X-Kenelafia-Timestamp']).toBe('1791187200')
    expect(headers['X-Kenelafia-Event']).toBe('booking.created')
    expect(headers['X-Kenelafia-Event-Id']).toBe(EVENT.eventId)
    expect(headers['X-Kenelafia-Signature']).toBe(signWebhookPayload(SECRET, 1791187200, BODY))
  })
})

describe('verifyWebhookSignature (the receiver side the README documents)', () => {
  const now = new Date('2026-10-05T08:00:00.000Z')
  const headers = webhookDeliveryHeaders(SECRET, EVENT, BODY, now)
  const base = {
    secret: SECRET,
    body: BODY,
    signatureHeader: headers['X-Kenelafia-Signature'],
    timestampHeader: headers['X-Kenelafia-Timestamp'],
    now,
  }

  it('accepts a fresh, intact delivery', () => {
    expect(verifyWebhookSignature(base)).toBe(true)
    expect(verifyWebhookSignature({ ...base, now: new Date(now.getTime() + 299_000) })).toBe(true)
  })

  it('refuses a replay older than the tolerance window', () => {
    expect(verifyWebhookSignature({ ...base, now: new Date(now.getTime() + 301_000) })).toBe(false)
  })

  it('refuses a replay whose timestamp was moved forward to look fresh', () => {
    expect(verifyWebhookSignature({ ...base, timestampHeader: String(1791187200 + 600) })).toBe(false)
  })

  it('refuses a tampered body, a wrong secret, and missing headers', () => {
    expect(verifyWebhookSignature({ ...base, body: BODY.replace('b', 'c') })).toBe(false)
    expect(verifyWebhookSignature({ ...base, secret: 'whsec_other' })).toBe(false)
    expect(verifyWebhookSignature({ ...base, signatureHeader: undefined })).toBe(false)
    expect(verifyWebhookSignature({ ...base, timestampHeader: undefined })).toBe(false)
    expect(verifyWebhookSignature({ ...base, timestampHeader: '1791187200.5' })).toBe(false)
  })
})
