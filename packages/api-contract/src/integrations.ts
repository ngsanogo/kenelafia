/**
 * Integration events: ids and times only — never PHI. Outbound webhook address policy is
 * server-only (DNS at register and at every delivery); the browser does not pre-judge a URL.
 */

export const WEBHOOK_EVENT_KINDS = [
  'booking.created',
  'booking.imported',
  'booking.cancelled',
  'subject_request.opened',
  'subject_request.fulfilled',
  'subject.erased',
  /** Emergency access traced on a workstation — ids/times only; never the justification text. */
  'break_glass.opened',
] as const

export type WebhookEventKind = (typeof WEBHOOK_EVENT_KINDS)[number]

export const WEBHOOK_EVENT_KIND_SET: Record<WebhookEventKind, true> = {
  'booking.created': true,
  'booking.imported': true,
  'booking.cancelled': true,
  'subject_request.opened': true,
  'subject_request.fulfilled': true,
  'subject.erased': true,
  'break_glass.opened': true,
}

export function isWebhookEventKind(value: unknown): value is WebhookEventKind {
  return typeof value === 'string' && Object.hasOwn(WEBHOOK_EVENT_KIND_SET, value)
}

export interface IntegrationEvent {
  eventId: string
  kind: WebhookEventKind
  siteId: string
  at: string
  /** Opaque identifiers only. */
  data: Record<string, string>
}

/**
 * One page of the events feed. `nextCursor` is opaque: pass it back as `?after=` to read on. It is
 * returned even when the page is empty (it then echoes the cursor that was sent), so a reader can
 * always store it.
 */
export interface IntegrationEventsPage {
  events: IntegrationEvent[]
  nextCursor: string
  /** True when the page was full: read again at once rather than on the next poll. */
  hasMore: boolean
  serverTime: string
}

export const INTEGRATION_EVENTS_PAGE_DEFAULT = 100
export const INTEGRATION_EVENTS_PAGE_MAX = 200

/** Largest value a PostgreSQL BIGINT can carry — the cursor is one. */
const MAX_BIGINT = 9_223_372_036_854_775_807n

/**
 * A feed cursor as sent on the wire: a non-negative decimal integer that fits a BIGINT, written
 * without a sign or leading zeros. `'0'` reads from the start.
 */
export function isIntegrationEventCursor(value: unknown): value is string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value)) return false
  return BigInt(value) <= MAX_BIGINT
}

/** Headers of a webhook delivery. Receivers should treat the names case-insensitively. */
export const WEBHOOK_HEADERS = {
  /** `v1=<hex HMAC-SHA256 of "<timestamp>.<raw body>">` keyed by the webhook secret. */
  signature: 'X-Kenelafia-Signature',
  /** Unix time in seconds at which this attempt was signed. */
  timestamp: 'X-Kenelafia-Timestamp',
  event: 'X-Kenelafia-Event',
  /** Same value on every retry of one event: the receiver's de-duplication key. */
  eventId: 'X-Kenelafia-Event-Id',
} as const

export const WEBHOOK_SIGNATURE_VERSION = 'v1'

/** How far a receiver should let a signed timestamp drift from its own clock before refusing. */
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300

/** A webhook whose deliveries failed this many times in a row is switched off. */
export const WEBHOOK_DISABLE_AFTER_FAILURES = 5

/** Each event fans out to every subscribed webhook; the bound keeps one event one burst. */
export const MAX_WEBHOOKS_PER_FACILITY = 10

export const API_KEY_NAME_MAX_LENGTH = 80

/** Why the last delivery attempt failed — a closed list the panel can phrase. */
export const WEBHOOK_DELIVERY_ERRORS = [
  /** No answer within the per-attempt time budget. */
  'timeout',
  /** Connection refused, reset, or a TLS failure. */
  'network',
  /** The host name did not resolve. */
  'dns',
  /** The host resolved to a private, loopback or otherwise internal address. */
  'address_refused',
  /** The receiver answered 3xx. Redirects are never followed. */
  'redirect',
  /** The receiver answered, with a status outside 2xx. */
  'http_status',
] as const

export type WebhookDeliveryError = (typeof WEBHOOK_DELIVERY_ERRORS)[number]

export function isWebhookDeliveryError(value: unknown): value is WebhookDeliveryError {
  return typeof value === 'string' && (WEBHOOK_DELIVERY_ERRORS as readonly string[]).includes(value)
}

export interface FacilityApiKeySummary {
  keyId: string
  name: string
  tokenPrefix: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

export interface FacilityApiKeyCreated extends FacilityApiKeySummary {
  /** Shown once. */
  token: string
}

export interface WebhookDeliveryHealth {
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  /** HTTP status of the last attempt, `null` when no answer came back. */
  lastStatus: number | null
  lastError: WebhookDeliveryError | null
  /** Deliveries (not attempts) that failed in a row; a success resets it. */
  consecutiveFailures: number
}

export interface FacilityWebhookSummary {
  webhookId: string
  url: string
  events: WebhookEventKind[]
  enabled: boolean
  /** Set when the server switched the webhook off after repeated failures. */
  disabledAt: string | null
  createdAt: string
  delivery: WebhookDeliveryHealth
}

export interface FacilityWebhookCreated extends FacilityWebhookSummary {
  /** Shown once. HMAC key for `X-Kenelafia-Signature`. */
  secret: string
}
