/**
 * Webhook delivery: bounded retries in this process, outcome recorded per webhook, automatic
 * switch-off after repeated failure.
 *
 * In-process on purpose. The background-job registry is a one-minute sweep scheduler,
 * not a work queue, and a durable delivery queue would be a second outbox beside the one that
 * already exists: `facility_outbound_events`, which the events feed serves by cursor. So the push
 * is a best-effort NOTIFICATION and the feed is the durable record. A receiver that must not miss
 * an event reconciles from the feed with its stored cursor; a delivery whose retries were cut short
 * by a restart is exactly the case that reconciliation covers.
 *
 * What is bounded: attempts per event (four), the wait between them (10 s, 1 min, 5 min), each
 * attempt (`WEBHOOK_ATTEMPT_TIMEOUT_MS`), and the webhooks per facility (`MAX_WEBHOOKS_PER_FACILITY`).
 * A webhook whose deliveries fail `WEBHOOK_DISABLE_AFTER_FAILURES` times in a row is switched off
 * and stays off until an administrator turns it back on.
 */
import type pg from 'pg'
import {
  WEBHOOK_DISABLE_AFTER_FAILURES,
  type IntegrationEvent,
  type WebhookDeliveryError,
} from '@kenelafia/api-contract'
import { withTenant } from '../db/db.js'
import { requirePayloadKeyring } from '../config.js'
import { decryptField } from '../crypto/payloadCrypto.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import type { EgressPolicy } from './addressPolicy.js'
import {
  isRetryable,
  postWebhook,
  systemResolver,
  webhookEgressPolicy,
  WEBHOOK_ATTEMPT_TIMEOUT_MS,
  type EgressOutcome,
  type Resolver,
} from './egress.js'
import { webhookDeliveryHeaders } from './signature.js'

/** Waits before the second, third and fourth attempt. */
const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [10_000, 60_000, 300_000]

export interface DeliveryOptions {
  /** Attempts = `retryDelaysMs.length + 1`. */
  retryDelaysMs: readonly number[]
  timeoutMs: number
  policy: EgressPolicy
  resolve: Resolver
  disableAfter: number
}

function defaultDeliveryOptions(): DeliveryOptions {
  return {
    retryDelaysMs: WEBHOOK_RETRY_DELAYS_MS,
    timeoutMs: WEBHOOK_ATTEMPT_TIMEOUT_MS,
    policy: webhookEgressPolicy(),
    resolve: systemResolver,
    disableAfter: WEBHOOK_DISABLE_AFTER_FAILURES,
  }
}

export interface WebhookDeliveryResult {
  webhookId: string
  delivered: boolean
  attempts: number
  /** True when this delivery's failure is the one that switched the webhook off. */
  disabled: boolean
}

interface Target {
  webhook_id: string
  url: string
  secret_enc: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    // Unref'd: a pending retry must never be what keeps a shutting-down process alive. The retry
    // is then lost, and the feed covers it (see the header).
    setTimeout(resolve, ms).unref()
  })
}

/**
 * Record one attempt. Returns whether the webhook still exists AND is still on — a webhook deleted
 * or switched off while a retry was waiting gets no further attempt.
 */
async function recordAttempt(
  pool: pg.Pool,
  siteId: string,
  webhookId: string,
  outcome: EgressOutcome,
  at: Date,
): Promise<boolean> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    outcome.ok
      ? client.query<{ enabled: boolean }>(
          `UPDATE facility_webhooks
              SET last_attempt_at = $3, last_success_at = $3, last_status = $4,
                  last_error = NULL, consecutive_failures = 0
            WHERE site_id = $1 AND webhook_id = $2
          RETURNING enabled`,
          [siteId, webhookId, at, outcome.status],
        )
      : client.query<{ enabled: boolean }>(
          `UPDATE facility_webhooks
              SET last_attempt_at = $3, last_status = $4, last_error = $5
            WHERE site_id = $1 AND webhook_id = $2
          RETURNING enabled`,
          [siteId, webhookId, at, outcome.status, outcome.error satisfies WebhookDeliveryError],
        ),
  )
  return rows[0]?.enabled === true
}

/**
 * Count one failed DELIVERY (every attempt for one event used up) and switch the webhook off when
 * the run reaches the threshold. One statement: concurrent deliveries to the same webhook each
 * increment atomically, and the right-hand sides read the row as it was before this update.
 */
async function recordFailedDelivery(
  pool: pg.Pool,
  siteId: string,
  webhookId: string,
  disableAfter: number,
): Promise<boolean> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{ newly_disabled: boolean }>(
      `UPDATE facility_webhooks
          SET consecutive_failures = consecutive_failures + 1,
              enabled = CASE WHEN consecutive_failures + 1 >= $3 THEN false ELSE enabled END,
              disabled_at = CASE
                WHEN enabled AND consecutive_failures + 1 >= $3 THEN now()
                ELSE disabled_at
              END
        WHERE site_id = $1 AND webhook_id = $2
      RETURNING (disabled_at IS NOT NULL AND NOT enabled AND consecutive_failures = $3) AS newly_disabled`,
      [siteId, webhookId, disableAfter],
    ),
  )
  return rows[0]?.newly_disabled === true
}

async function deliverToOne(
  pool: pg.Pool,
  siteId: string,
  target: Target,
  secret: string,
  event: IntegrationEvent,
  options: DeliveryOptions,
): Promise<WebhookDeliveryResult> {
  const body = JSON.stringify(event)
  const maxAttempts = options.retryDelaysMs.length + 1
  let attempts = 0
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) await sleep(options.retryDelaysMs[attempt - 2])
    attempts = attempt
    const outcome = await postWebhook(
      target.url,
      body,
      webhookDeliveryHeaders(secret, event, body, new Date()),
      { policy: options.policy, resolve: options.resolve, timeoutMs: options.timeoutMs },
    )
    const stillOn = await recordAttempt(pool, siteId, target.webhook_id, outcome, new Date())
    if (outcome.ok) return { webhookId: target.webhook_id, delivered: true, attempts, disabled: false }
    // Site and webhook ids, the closed error code and the status — never the URL (it is tenant
    // text and may carry a token in its path) and never the body.
    log('warn', 'webhook_attempt_failed', {
      site: siteId,
      webhook: target.webhook_id,
      attempt,
      error: outcome.error,
      status: outcome.status,
    })
    if (!stillOn) return { webhookId: target.webhook_id, delivered: false, attempts, disabled: false }
    if (!isRetryable(outcome)) break
  }
  const disabled = await recordFailedDelivery(pool, siteId, target.webhook_id, options.disableAfter)
  if (disabled) {
    log('warn', 'webhook_disabled_after_failures', {
      site: siteId,
      webhook: target.webhook_id,
      failures: options.disableAfter,
    })
  }
  return { webhookId: target.webhook_id, delivered: false, attempts, disabled }
}

/**
 * Deliver one event to every enabled webhook of the site that subscribed to its kind, retrying
 * each as {@link DeliveryOptions} says. Resolves when every webhook is delivered or given up on.
 */
export async function deliverEventToWebhooks(
  pool: pg.Pool,
  siteId: string,
  event: IntegrationEvent,
  options: DeliveryOptions = defaultDeliveryOptions(),
): Promise<WebhookDeliveryResult[]> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<Target>(
      `SELECT webhook_id, url, secret_enc FROM facility_webhooks
        WHERE site_id = $1 AND enabled AND $2 = ANY(events)
        ORDER BY created_at`,
      [siteId, event.kind],
    ),
  )
  if (rows.length === 0) return []
  const keyring = requirePayloadKeyring()
  const deliveries: Promise<WebhookDeliveryResult>[] = []
  for (const target of rows) {
    let secret: string | null
    try {
      secret = decryptField(keyring, siteId, target.secret_enc)
    } catch (err) {
      secret = null
      // A server-side key problem, not the receiver's fault: it does not count against the webhook.
      log('error', 'webhook_secret_unreadable', {
        site: siteId,
        webhook: target.webhook_id,
        error: errorName(err),
      })
    }
    if (!secret) continue
    deliveries.push(deliverToOne(pool, siteId, target, secret, event, options))
  }
  return Promise.all(deliveries)
}

const inFlight = new Set<Promise<unknown>>()

/**
 * Start delivering in the background and return at once. Never rejects, never throws: a delivery
 * failure is recorded on the webhook and logged, and the caller (a booking, an erasure) is never
 * the one to pay for a receiver being down.
 */
export function startWebhookDelivery(
  pool: pg.Pool,
  siteId: string,
  event: IntegrationEvent,
  options?: DeliveryOptions,
): void {
  const run = deliverEventToWebhooks(pool, siteId, event, options)
    .catch((err: unknown) => {
      log('error', 'webhook_delivery_failed', {
        site: siteId,
        kind: event.kind,
        error: errorName(err),
        code: errorCode(err),
      })
    })
    .finally(() => {
      inFlight.delete(run)
    })
  inFlight.add(run)
}

/**
 * Wait until every background delivery started so far has finished. A test seam: the delivery suite
 * emits events through the real path and must know when their background deliveries are done.
 * Shutdown does not wait for them — a retry still pending is lost on exit, and receivers reconcile
 * from the event feed.
 */
export async function drainWebhookDeliveries(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight])
}
