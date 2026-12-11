import type pg from 'pg'
import type { ApplyOutcome, ApplyReason, WireChange } from '@kenelafia/api-contract'
import { changePayloadHash, encryptPayload, type PayloadKeyring } from '../../crypto/payloadCrypto.js'

/**
 * Duplicates WITHIN THIS TENANT. The scope is explicit; it does not rest on RLS alone.
 *
 * `change_id` is chosen by the client. The primary key is `(site_id, change_id)`, as for
 * `entities`: a global `change_id` key would let an identifier already taken by another facility
 * fail the WHOLE batch with a 500 — a cross-tenant denial-of-service vector — even though the
 * duplicate check above only ever sees the current tenant (RLS).
 */
export async function findDuplicateChangeIds(
  client: pg.PoolClient,
  siteId: string,
  changeIds: string[],
): Promise<Set<string>> {
  if (changeIds.length === 0) return new Set()
  const { rows } = await client.query<{ change_id: string }>(
    'SELECT change_id FROM sync_received WHERE site_id = $1 AND change_id = ANY($2::uuid[])',
    [siteId, changeIds],
  )
  return new Set(rows.map((r) => r.change_id))
}

/**
 * Append received-ledger rows. The push path buffers then calls this once;
 * a single-row call is still valid for tools and tests.
 */
type ReceivedLedgerRow = {
  changeId: string
  entityType: string
  entityId: string
  outcome: ApplyOutcome
  payloadHash: string
}

type ReviewLedgerRow = {
  changeId: string
  reason: ApplyReason
  payloadJson: string
  entityType: string
  entityId: string
  op: string
}

async function insertReceivedRows(
  client: pg.PoolClient,
  siteId: string,
  deviceId: string,
  rows: ReceivedLedgerRow[],
): Promise<void> {
  if (rows.length === 0) return
  await client.query(
    `INSERT INTO sync_received (change_id, site_id, device_id, entity_type, entity_id, outcome, payload_hash)
     SELECT c, $1, $2, et, eid, o, h
     FROM UNNEST($3::uuid[], $4::text[], $5::uuid[], $6::text[], $7::text[])
       AS t(c, et, eid, o, h)`,
    [
      siteId,
      deviceId,
      rows.map((r) => r.changeId),
      rows.map((r) => r.entityType),
      rows.map((r) => r.entityId),
      rows.map((r) => r.outcome),
      rows.map((r) => r.payloadHash),
    ],
  )
}

async function insertReviewRows(
  client: pg.PoolClient,
  siteId: string,
  deviceId: string,
  rows: ReviewLedgerRow[],
): Promise<void> {
  if (rows.length === 0) return
  await client.query(
    `INSERT INTO sync_review (change_id, site_id, device_id, reason, payload, entity_type, entity_id, op)
     SELECT c, $1, $2, reason, payload::jsonb, et, eid, op
     FROM UNNEST($3::uuid[], $4::text[], $5::text[], $6::text[], $7::uuid[], $8::text[])
       AS t(c, reason, payload, et, eid, op)
     ON CONFLICT (site_id, change_id) DO NOTHING`,
    [
      siteId,
      deviceId,
      rows.map((r) => r.changeId),
      rows.map((r) => r.reason),
      rows.map((r) => r.payloadJson),
      rows.map((r) => r.entityType),
      rows.map((r) => r.entityId),
      rows.map((r) => r.op),
    ],
  )
}

/**
 * Defers the sync_received / sync_review INSERTs until the push loop finishes, then writes each
 * table in one multi-row statement. Encryption and hashing still run per change (CPU);
 * the round-trip cost does not. Safe inside a batch because nothing in the apply loop reads those
 * tables mid-flight — duplicates were preloaded, and the transaction rolls back on any throw.
 */
export function createSyncLedgerBuffer(
  client: pg.PoolClient,
  siteId: string,
  deviceId: string,
  keyring: PayloadKeyring,
  payloadSecret: string,
): {
  review: (change: WireChange, reason: ApplyReason) => void
  received: (change: WireChange, outcome: ApplyOutcome) => void
  flush: () => Promise<void>
} {
  const reviews: ReviewLedgerRow[] = []
  const received: ReceivedLedgerRow[] = []
  return {
    review(change, reason) {
      const stored = encryptPayload(keyring, siteId, change as unknown as Record<string, unknown>)
      reviews.push({
        changeId: change.changeId,
        reason,
        payloadJson: JSON.stringify(stored),
        entityType: change.entityType,
        entityId: change.entityId,
        op: change.op,
      })
    },
    received(change, outcome) {
      received.push({
        changeId: change.changeId,
        entityType: change.entityType,
        entityId: change.entityId,
        outcome,
        payloadHash: changePayloadHash(payloadSecret, change as unknown as Record<string, unknown>),
      })
    },
    async flush() {
      // Reviews first: an investigator reading mid-flight after a crash of the flush itself
      // still sees why a change was parked even if the received row never landed (same txn).
      await insertReviewRows(client, siteId, deviceId, reviews)
      reviews.length = 0
      await insertReceivedRows(client, siteId, deviceId, received)
      received.length = 0
    },
  }
}
