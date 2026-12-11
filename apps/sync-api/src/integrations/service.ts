/**
 * Facility integration keys, signed webhooks, and an event log.
 *
 * Payloads are ids and timestamps. A name, phone or diagnosis must never land here.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type {
  FacilityApiKeyCreated,
  FacilityApiKeySummary,
  FacilityWebhookCreated,
  FacilityWebhookSummary,
  IntegrationEvent,
  IntegrationEventsPage,
  ProblemCode,
  WebhookEventKind,
} from '@kenelafia/api-contract'
import {
  isWebhookDeliveryError,
  isWebhookEventKind,
  MAX_WEBHOOKS_PER_FACILITY,
} from '@kenelafia/api-contract'
import { hashToken, newToken } from '../auth/auth.js'
import { asTenant, withTenant, withTransaction } from '../db/db.js'
import { requirePayloadKeyring } from '../config.js'
import { encryptField } from '../crypto/payloadCrypto.js'
import { insertAccessAuditRow } from '../audit/accessAuditDigest.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import { checkWebhookUrl } from './addressPolicy.js'
import { resolveAndVet, systemResolver, webhookEgressPolicy, type Resolver } from './egress.js'
import { startWebhookDelivery } from './delivery.js'

/**
 * Two-key advisory lock namespace for "one site's events are being numbered". The second key is
 * `hashtext(site_id)`; a hash collision between two sites only serialises them, it never mixes
 * their numbering. (Two-int keys never collide with the migration lock, which is a single bigint.)
 */
const EVENT_ORDER_LOCK = 4_915_407

/** Who performed an administrative act, for the access journal. */
export interface IntegrationActor {
  userId: string
  deviceId: string
}

type AuditedAct =
  | 'integrations.key_created'
  | 'integrations.key_revoked'
  | 'integrations.webhook_created'
  | 'integrations.webhook_deleted'
  | 'integrations.webhook_enabled'

/**
 * Journal one integrations act in the caller's transaction, so the act and its trace commit or
 * fail together. A new API key or a new outbound channel decides where facility events leave to:
 * §5 asks who opened it and when. The `reason` names the key or the destination ORIGIN (never the
 * path, which may carry a receiver's token), sealed like every audit reason.
 */
async function journal(
  client: pg.PoolClient,
  siteId: string,
  actor: IntegrationActor,
  action: AuditedAct,
  target: { type: 'ApiKey' | 'Webhook'; id: string },
  note: string | null,
): Promise<void> {
  const row = await insertAccessAuditRow(client, {
    id: randomUUID(),
    siteId,
    deviceId: actor.deviceId,
    userId: actor.userId,
    userIdAttested: 'attested',
    authoritativeUserId: actor.userId,
    action,
    targetType: target.type,
    targetId: target.id,
    emergency: false,
    reason: note ? encryptField(requirePayloadKeyring(), siteId, note) : null,
    at: new Date(),
  })
  // A fresh id cannot conflict; no row means the journal did not take it. Refuse the act.
  if (!row) throw new Error(`${action} audit row was not written`)
}

// ── API keys ────────────────────────────────────────────────────────────────
// `facility_api_keys` is read before any tenant is known (bearer lookup), so it has no RLS and is
// reached only through the pool's owner connection; the tenant role holds no grant on it.

export async function createApiKey(
  pool: pg.Pool,
  siteId: string,
  name: string,
  actor: IntegrationActor,
): Promise<FacilityApiKeyCreated> {
  const keyId = randomUUID()
  const token = `klf_${newToken()}`
  const tokenPrefix = token.slice(0, 12)
  const createdAt = await withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ created_at: Date }>(
      `INSERT INTO facility_api_keys (site_id, key_id, name, token_hash, token_prefix, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING created_at`,
      [siteId, keyId, name, hashToken(token), tokenPrefix, actor.userId],
    )
    // The key row is owner-only (no tenant grant); its journal row is the facility's, under RLS.
    await asTenant(client, siteId, (tenant) =>
      journal(
        tenant,
        siteId,
        actor,
        'integrations.key_created',
        { type: 'ApiKey', id: keyId },
        `name: ${name}`,
      ),
    )
    return rows[0].created_at
  })
  return {
    keyId,
    name,
    tokenPrefix,
    token,
    createdAt: createdAt.toISOString(),
    lastUsedAt: null,
    revokedAt: null,
  }
}

export async function listApiKeys(pool: pg.Pool, siteId: string): Promise<FacilityApiKeySummary[]> {
  const { rows } = await pool.query<{
    key_id: string
    name: string
    token_prefix: string
    created_at: Date
    last_used_at: Date | null
    revoked_at: Date | null
  }>(
    `SELECT key_id, name, token_prefix, created_at, last_used_at, revoked_at
       FROM facility_api_keys WHERE site_id = $1 ORDER BY created_at DESC`,
    [siteId],
  )
  return rows.map((r) => ({
    keyId: r.key_id,
    name: r.name,
    tokenPrefix: r.token_prefix,
    createdAt: r.created_at.toISOString(),
    lastUsedAt: r.last_used_at?.toISOString() ?? null,
    revokedAt: r.revoked_at?.toISOString() ?? null,
  }))
}

/**
 * Revoke a key. `false` when the site has no such key; revoking an already-revoked key is a
 * success that changes nothing and writes no second journal row.
 */
export async function revokeApiKey(
  pool: pg.Pool,
  siteId: string,
  keyId: string,
  actor: IntegrationActor,
): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ was_active: boolean }>(
      `SELECT revoked_at IS NULL AS was_active FROM facility_api_keys
        WHERE site_id = $1 AND key_id = $2 FOR UPDATE`,
      [siteId, keyId],
    )
    const row = rows[0]
    if (!row) return false
    if (!row.was_active) return true
    await client.query(
      `UPDATE facility_api_keys SET revoked_at = now() WHERE site_id = $1 AND key_id = $2`,
      [siteId, keyId],
    )
    await asTenant(client, siteId, (tenant) =>
      journal(tenant, siteId, actor, 'integrations.key_revoked', { type: 'ApiKey', id: keyId }, null),
    )
    return true
  })
}

export async function resolveApiKey(
  pool: pg.Pool,
  token: string,
): Promise<{ siteId: string; keyId: string } | null> {
  if (!token.startsWith('klf_')) return null
  // Join `sites` so a suspended (or deleted) facility's keys stop answering — the same rule
  // device-bearer and person-session paths enforce. Updating `last_used_at` only for an active
  // site keeps the clock honest: a probe against a suspended key must not look like live traffic.
  const { rows } = await pool.query<{ site_id: string; key_id: string }>(
    `UPDATE facility_api_keys k
        SET last_used_at = now()
      FROM sites s
      WHERE k.token_hash = $1
        AND k.revoked_at IS NULL
        AND s.id = k.site_id
        AND s.status = 'active'
      RETURNING k.site_id, k.key_id`,
    [hashToken(token)],
  )
  const row = rows[0]
  return row ? { siteId: row.site_id, keyId: row.key_id } : null
}

// ── Webhooks ────────────────────────────────────────────────────────────────

export type CreateWebhookResult =
  | { ok: true; body: FacilityWebhookCreated }
  | { ok: false; field: 'url' | 'events' }
  | { ok: false; code: Extract<ProblemCode, `integrations.${string}`> }

/**
 * Register a webhook. The URL is judged by the egress policy here AND again at every delivery: a
 * name can be re-pointed after registration, so this check is early feedback for the
 * administrator, not the guard (that one is `egress.ts`).
 */
export async function createWebhook(
  pool: pg.Pool,
  siteId: string,
  input: { url: string; events: WebhookEventKind[] },
  actor: IntegrationActor,
  resolve: Resolver = systemResolver,
): Promise<CreateWebhookResult> {
  const policy = webhookEgressPolicy()
  const checked = checkWebhookUrl(input.url, policy)
  if (!checked.ok) {
    return checked.reason === 'malformed'
      ? { ok: false, field: 'url' }
      : { ok: false, code: 'integrations.webhook_url_refused' }
  }
  const events = [...new Set(input.events.filter(isWebhookEventKind))]
  if (events.length === 0) return { ok: false, field: 'events' }
  const vetted = await resolveAndVet(checked.host, policy, resolve)
  if (!vetted.ok) {
    return {
      ok: false,
      code:
        vetted.error === 'address_refused'
          ? 'integrations.webhook_url_refused'
          : 'integrations.webhook_url_unresolved',
    }
  }

  const url = checked.url.href
  const webhookId = randomUUID()
  const secret = `whsec_${newToken()}`
  const keyring = requirePayloadKeyring()
  const created = await withTenant(pool, siteId, async (client) => {
    // Counted under a per-site lock so two concurrent registrations cannot both squeeze under
    // the bound.
    await client.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [EVENT_ORDER_LOCK + 1, siteId])
    const count = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM facility_webhooks WHERE site_id = $1',
      [siteId],
    )
    if (Number(count.rows[0]?.n ?? 0) >= MAX_WEBHOOKS_PER_FACILITY) return null
    const { rows } = await client.query<{ created_at: Date }>(
      `INSERT INTO facility_webhooks (site_id, webhook_id, url, secret_enc, events)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING created_at`,
      [siteId, webhookId, url, encryptField(keyring, siteId, secret), events],
    )
    await journal(
      client,
      siteId,
      actor,
      'integrations.webhook_created',
      { type: 'Webhook', id: webhookId },
      `destination: ${checked.url.origin}`,
    )
    return rows[0].created_at
  })
  if (!created) return { ok: false, code: 'integrations.webhook_limit_reached' }
  return {
    ok: true,
    body: {
      webhookId,
      url,
      events,
      enabled: true,
      disabledAt: null,
      createdAt: created.toISOString(),
      delivery: {
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastStatus: null,
        lastError: null,
        consecutiveFailures: 0,
      },
      secret,
    },
  }
}

export async function listWebhooks(pool: pg.Pool, siteId: string): Promise<FacilityWebhookSummary[]> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{
      webhook_id: string
      url: string
      events: string[]
      enabled: boolean
      disabled_at: Date | null
      created_at: Date
      last_attempt_at: Date | null
      last_success_at: Date | null
      last_status: number | null
      last_error: string | null
      consecutive_failures: number
    }>(
      `SELECT webhook_id, url, events, enabled, disabled_at, created_at, last_attempt_at,
              last_success_at, last_status, last_error, consecutive_failures
         FROM facility_webhooks WHERE site_id = $1 ORDER BY created_at DESC`,
      [siteId],
    ),
  )
  return rows.map((r) => ({
    webhookId: r.webhook_id,
    url: r.url,
    events: r.events.filter(isWebhookEventKind),
    enabled: r.enabled,
    disabledAt: r.disabled_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
    delivery: {
      lastAttemptAt: r.last_attempt_at?.toISOString() ?? null,
      lastSuccessAt: r.last_success_at?.toISOString() ?? null,
      lastStatus: r.last_status,
      lastError: isWebhookDeliveryError(r.last_error) ? r.last_error : null,
      consecutiveFailures: r.consecutive_failures,
    },
  }))
}

export async function deleteWebhook(
  pool: pg.Pool,
  siteId: string,
  webhookId: string,
  actor: IntegrationActor,
): Promise<boolean> {
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{ url: string }>(
      `DELETE FROM facility_webhooks WHERE site_id = $1 AND webhook_id = $2 RETURNING url`,
      [siteId, webhookId],
    )
    const row = rows[0]
    if (!row) return false
    let origin: string | null = null
    try {
      origin = new URL(row.url).origin
    } catch {
      origin = null
    }
    await journal(
      client,
      siteId,
      actor,
      'integrations.webhook_deleted',
      { type: 'Webhook', id: webhookId },
      origin ? `destination: ${origin}` : null,
    )
    return true
  })
}

/**
 * Turn a webhook back on after the server switched it off, with a clean failure count. `false`
 * when there is no such webhook. Turning on one that is already on changes nothing.
 */
export async function enableWebhook(
  pool: pg.Pool,
  siteId: string,
  webhookId: string,
  actor: IntegrationActor,
): Promise<boolean> {
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{ enabled: boolean }>(
      `SELECT enabled FROM facility_webhooks WHERE site_id = $1 AND webhook_id = $2 FOR UPDATE`,
      [siteId, webhookId],
    )
    const row = rows[0]
    if (!row) return false
    if (row.enabled) return true
    await client.query(
      `UPDATE facility_webhooks
          SET enabled = true, disabled_at = NULL, consecutive_failures = 0
        WHERE site_id = $1 AND webhook_id = $2`,
      [siteId, webhookId],
    )
    await journal(
      client,
      siteId,
      actor,
      'integrations.webhook_enabled',
      { type: 'Webhook', id: webhookId },
      null,
    )
    return true
  })
}

// ── Events ──────────────────────────────────────────────────────────────────

/** An events page before the route stamps `serverTime` — the contract's `IntegrationEventsPage`. */
export type EventPage = Omit<IntegrationEventsPage, 'serverTime'>

/**
 * One page of the site's events strictly after `after`, in `seq` order.
 *
 * `seq` is unique and allocated by the database, and events of one site commit in `seq` order
 * (see {@link emitIntegrationEvent}), so `seq > cursor` can neither skip nor repeat a row. The
 * cursor advances over a row of an unknown kind too: skipping it from the page must not pin the
 * reader on it forever.
 */
export async function listEvents(
  pool: pg.Pool,
  siteId: string,
  page: { after: string; limit: number },
): Promise<EventPage> {
  // The cursor travels as text (a BIGINT can exceed JavaScript's safe integers), but it must NOT be
  // aliased `seq`: an output column named like the input one wins in ORDER BY, which would then
  // sort as TEXT — "10000" before "8301" — and end the walk early at every digit boundary.
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{
      cursor: string
      event_id: string
      kind: string
      payload: Record<string, string>
      created_at: Date
    }>(
      `SELECT seq::text AS cursor, event_id, kind, payload, created_at FROM facility_outbound_events
        WHERE site_id = $1 AND seq > $2::bigint
        ORDER BY facility_outbound_events.seq ASC LIMIT $3`,
      [siteId, page.after, page.limit],
    ),
  )
  const events = rows.flatMap((r) =>
    isWebhookEventKind(r.kind)
      ? [{ eventId: r.event_id, kind: r.kind, siteId, at: r.created_at.toISOString(), data: r.payload }]
      : [],
  )
  return {
    events,
    nextCursor: rows.length > 0 ? rows[rows.length - 1].cursor : page.after,
    hasMore: rows.length === page.limit,
  }
}

/**
 * Store one event and start delivering it. NEVER rejects.
 *
 * Callers sit on paths that must not fail because of an integration: an anonymous public booking,
 * an erasure, a subject request. `index.ts` exits the process on an unhandled rejection, so a
 * failure to record is logged by name and swallowed instead: the act itself has already succeeded
 * and stays succeeded, and the missing event is visible in the log
 * (`integration_event_not_recorded`), which is the honest trace available.
 *
 * Numbering: the per-site transaction lock is taken BEFORE the insert draws its `seq`, and held
 * until commit. One site's events therefore commit in `seq` order, which is what lets the feed page
 * on `seq > cursor` without ever skipping a row that committed late.
 */
export async function emitIntegrationEvent(
  pool: pg.Pool,
  siteId: string,
  kind: WebhookEventKind,
  data: Record<string, string>,
): Promise<void> {
  let event: IntegrationEvent
  try {
    event = await withTenant(pool, siteId, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [EVENT_ORDER_LOCK, siteId])
      const eventId = randomUUID()
      const { rows } = await client.query<{ created_at: Date }>(
        `INSERT INTO facility_outbound_events (site_id, event_id, kind, payload, created_at)
         VALUES ($1, $2, $3, $4, clock_timestamp())
         RETURNING created_at`,
        [siteId, eventId, kind, JSON.stringify(data)],
      )
      return { eventId, kind, siteId, at: rows[0].created_at.toISOString(), data }
    })
  } catch (err) {
    log('error', 'integration_event_not_recorded', {
      site: siteId,
      kind,
      error: errorName(err),
      code: errorCode(err),
    })
    return
  }
  try {
    startWebhookDelivery(pool, siteId, event)
  } catch (err) {
    log('error', 'webhook_delivery_not_started', { site: siteId, kind, error: errorName(err) })
  }
}
