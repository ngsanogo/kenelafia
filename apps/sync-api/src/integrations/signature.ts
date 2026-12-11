/**
 * Webhook signatures.
 *
 * The signed string is `<timestamp>.<raw body>`, the timestamp travels in its own header, and the
 * signature header names its scheme (`v1=`). Signing the body alone would let anyone who captured
 * a delivery replay it forever with a valid signature; binding the time lets a receiver refuse
 * anything older than its tolerance window.
 *
 * Each retry is signed afresh with its own timestamp, so a retry minutes later is still inside a
 * receiver's window. The event id is identical on every retry: that, not the signature, is what a
 * receiver de-duplicates on.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import {
  WEBHOOK_HEADERS,
  WEBHOOK_SIGNATURE_VERSION,
  WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS,
  type IntegrationEvent,
} from '@kenelafia/api-contract'

/** `v1=<hex>` over `<timestampSeconds>.<body>`. */
export function signWebhookPayload(secret: string, timestampSeconds: number, body: string): string {
  const mac = createHmac('sha256', secret).update(`${timestampSeconds}.${body}`).digest('hex')
  return `${WEBHOOK_SIGNATURE_VERSION}=${mac}`
}

/** Every header of one delivery attempt, signed at `now`. */
export function webhookDeliveryHeaders(
  secret: string,
  event: IntegrationEvent,
  body: string,
  now: Date,
): Record<string, string> {
  const timestamp = Math.floor(now.getTime() / 1000)
  return {
    'Content-Type': 'application/json',
    'User-Agent': 'Kenelafia-Webhooks/1',
    [WEBHOOK_HEADERS.event]: event.kind,
    [WEBHOOK_HEADERS.eventId]: event.eventId,
    [WEBHOOK_HEADERS.timestamp]: String(timestamp),
    [WEBHOOK_HEADERS.signature]: signWebhookPayload(secret, timestamp, body),
  }
}

/**
 * The receiver's side, as the module README describes it. The server never calls this; it exists
 * so the documented verification is executable and tested, not prose.
 */
export function verifyWebhookSignature(input: {
  secret: string
  body: string
  signatureHeader: string | undefined
  timestampHeader: string | undefined
  now: Date
  toleranceSeconds?: number
}): boolean {
  const tolerance = input.toleranceSeconds ?? WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS
  if (!input.timestampHeader || !/^[0-9]{1,12}$/.test(input.timestampHeader)) return false
  const timestamp = Number(input.timestampHeader)
  if (Math.abs(Math.floor(input.now.getTime() / 1000) - timestamp) > tolerance) return false
  const expected = Buffer.from(signWebhookPayload(input.secret, timestamp, input.body))
  const received = Buffer.from(input.signatureHeader ?? '')
  return received.length === expected.length && timingSafeEqual(received, expected)
}
