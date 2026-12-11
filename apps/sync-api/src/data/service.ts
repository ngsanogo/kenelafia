import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type { EntityKind } from '@kenelafia/api-contract'
import { withTenant } from '../db/db.js'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { decryptPayload, encryptField } from '../crypto/payloadCrypto.js'
import { insertAccessAuditRow } from '../audit/accessAuditDigest.js'
import { rejoinPatientPayload } from '../crypto/identityVault.js'
import { purgeFeedPageIn, type PurgeFeedPageBody } from '../sync/service.js'

/**
 * Data-extraction service — the warehouse feed behind `/api/v1/data`.
 *
 * Serves the FULL decrypted payloads the server stores, for the facility's own
 * data-engineering pipeline (ELT into a warehouse / OMOP load). Identified data under §5 rules:
 * the route layer gates on `warehouse:read`, and every PHI-bearing page is journalled in
 * `access_audit` IN THE SAME TRANSACTION as the read — an unaudited page cannot leave (§5's
 * "immutable audit log" is not optional for bulk reads, they are the easiest to forget).
 *
 * Research remains a DIFFERENT surface: pseudonymized, k-anonymized exports (research:*). This
 * feed must never be handed to a research role — the RBAC table enforces that.
 *
 * The gate is `warehouse:read` and NOT `data:export`, and the difference is the whole
 * fence: `data:export` is the in-app export of ONE record, held by several governance roles, and
 * it also opens the workstation backup export. Reading `data:export` here and widening the gate to
 * match would silently hand the identified bulk corpus of the entire facility to every role that
 * can print a discharge summary. `warehouse:read` is held by the headless `DataEngineer` ETL
 * identity alone, is ungrantable by override, and is not break-glass eligible.
 */

export interface DataFeedAuth {
  siteId: string
  deviceId: string
  /** Resolved person behind the device token — required (the audit row must name someone). */
  userId: string
}

export interface DataSummary {
  entityKinds: { kind: string; rowCount: number; tombstoneCount: number; maxUpdatedAtHlc: string }[]
  /** Highest `entity_purges.seq` for the site — where a fresh purge-feed consumer should stop. */
  purgeHead: number
}

/** Distinguishes what a journal row was a read OF — a payload page, volumetry, or erasure orders. */
type FeedTarget = 'DataFeed' | 'DataFeedSummary' | 'DataFeedPurges'

/**
 * Journal ONE read of this mount, in the caller's transaction — the single writer of the feed's
 * audit rows, so no route can serve a page under a differently-shaped (or absent) journal entry.
 *
 * Every route here journals, not only the payload one: `/purges` names the patients a facility was
 * ordered to erase, and `/summary` is the reconnaissance a bulk read starts with. §5 asks who looked
 * at what, and carrying no payload is not grounds to skip that.
 */
async function journalFeedRead(
  client: pg.PoolClient,
  auth: DataFeedAuth,
  targetType: FeedTarget,
  reason: string,
): Promise<void> {
  await insertAccessAuditRow(client, {
    id: randomUUID(),
    siteId: auth.siteId,
    deviceId: auth.deviceId,
    userId: auth.userId,
    userIdAttested: 'attested',
    authoritativeUserId: auth.userId,
    action: 'export',
    targetType,
    targetId: null,
    emergency: false,
    // Free-text audit reason is PHI-adjacent and encrypted at rest like every other.
    reason: encryptField(requirePayloadKeyring(), auth.siteId, reason),
    at: new Date().toISOString(),
  })
}

/**
 * Per-kind volumetry so an ETL can plan and verify completeness (excludes purged rows), journalled
 * in the same transaction as the aggregate.
 */
export async function dataSummaryAudited(pool: pg.Pool, auth: DataFeedAuth): Promise<DataSummary> {
  const siteId = auth.siteId
  return withTenant(pool, siteId, async (client) => {
    const kinds = await client.query<{
      entity_type: string
      row_count: string
      tombstone_count: string
      max_hlc: string
    }>(
      `SELECT entity_type,
              COUNT(*)::text AS row_count,
              (COUNT(*) FILTER (WHERE deleted_at IS NOT NULL))::text AS tombstone_count,
              MAX(updated_at_hlc) AS max_hlc
         FROM entities
        WHERE site_id = $1 AND purged_at IS NULL
        GROUP BY entity_type
        ORDER BY entity_type`,
      [siteId],
    )
    const purge = await client.query<{ head: string }>(
      'SELECT COALESCE(MAX(seq), 0)::text AS head FROM entity_purges WHERE site_id = $1',
      [siteId],
    )
    await journalFeedRead(
      client,
      auth,
      'DataFeedSummary',
      `data-feed summary kinds=${kinds.rows.length}`,
    )
    return {
      entityKinds: kinds.rows.map((r) => ({
        kind: r.entity_type,
        rowCount: Number(r.row_count),
        tombstoneCount: Number(r.tombstone_count),
        maxUpdatedAtHlc: r.max_hlc,
      })),
      purgeHead: Number(purge.rows[0]?.head ?? 0),
    }
  })
}

/**
 * One page of erasure orders, journalled in the same transaction as the read.
 *
 * Shares `purgeFeedPageIn` with the workstation mount, so the two can never disagree about the
 * cursor. What differs is deliberate: the workstation mount is unaudited and role-free — every
 * device must be able to learn what to destroy — while this one is a bulk read by a named ETL
 * identity, and the list of erased subjects is exactly the kind of read §5 wants attributable.
 */
export async function purgeFeedPageAudited(
  pool: pg.Pool,
  auth: DataFeedAuth,
  since: number,
  limit: number,
): Promise<PurgeFeedPageBody> {
  return withTenant(pool, auth.siteId, async (client) => {
    const page = await purgeFeedPageIn(client, auth.siteId, since, limit)
    await journalFeedRead(
      client,
      auth,
      'DataFeedPurges',
      `data-feed purges since=${since} served=${page.purges.length}`,
    )
    return page
  })
}

/**
 * One page of decrypted entities, journalled before it leaves.
 *
 * CURSOR — `change_seq > since`, in the order the server accepted the changes (ADR 0006 and 0008).
 * A record's stamp (`updated_at_hlc`) is its author's clock: a change sent late carries one the
 * warehouse has already passed, and paged by stamp it was never served. Numbers are unique in a
 * facility and committed in order, so nothing can still appear below one already read. A record is
 * served again each time a change of it is accepted.
 *
 * Tombstones (soft deletes) ARE served — a warehouse must learn about deletions; PURGED rows
 * (Art. 17 erasure) are NOT — their ids come from the purge feed, which is the order to destroy them
 * downstream too.
 *
 * The access_audit INSERT (+ its tamper digest) runs in the SAME transaction as the
 * SELECT: if journalling fails, the whole call throws and no data is returned. Fail-closed, never
 * a page served on a best-effort audit.
 */
export async function pullDataEntitiesAudited(
  pool: pg.Pool,
  auth: DataFeedAuth,
  entityType: EntityKind,
  sinceSeq: number,
  limit: number,
): Promise<{
  rows: {
    id: string
    payload: Record<string, unknown>
    updatedAtHlc: string
    serverUpdatedAt: string
    changeSeq: number
  }[]
}> {
  const keyring = requirePayloadKeyring()
  const identityKeyring = requireIdentityKeyring()
  return withTenant(pool, auth.siteId, async (client) => {
    // `entities.change_seq`, the number: a bare `change_seq` is the text selected here, and as
    // text 10 comes before 9.
    const res = await client.query<{
      id: string
      payload: Record<string, unknown>
      updated_at_hlc: string
      updated_at: Date
      change_seq: string
    }>(
      `SELECT id, payload, updated_at_hlc, updated_at, change_seq::text AS change_seq FROM entities
         WHERE site_id = $1 AND entity_type = $2 AND purged_at IS NULL AND change_seq > $3
         ORDER BY entities.change_seq
         LIMIT $4`,
      [auth.siteId, entityType, sinceSeq, limit],
    )

    // Journal the read in the SAME transaction as the SELECT: what this guarantees is that no
    // page can LEAVE unaudited — journalling failure rolls back the read. It does NOT journal
    // failed attempts (a decrypt throw below rolls the audit row back with everything else);
    // those surface in the observability log (`data_feed_failed`), not in access_audit.
    await journalFeedRead(
      client,
      auth,
      'DataFeed',
      `data-feed kind=${entityType} since=${sinceSeq} served=${res.rows.length}`,
    )

    const rows = []
    for (const r of res.rows) {
      let payload = decryptPayload(keyring, auth.siteId, r.payload)
      if (entityType === 'Patient') {
        payload = await rejoinPatientPayload(client, auth.siteId, r.id, payload, identityKeyring)
      }
      // `enc` is the workstation-disk envelope — opaque to the server and pure noise for a
      // warehouse. The decrypted domain fields ARE the record.
      const { enc: _enc, ...domain } = payload
      rows.push({
        id: r.id,
        payload: domain,
        updatedAtHlc: r.updated_at_hlc,
        serverUpdatedAt: r.updated_at.toISOString(),
        changeSeq: Number(r.change_seq),
      })
    }
    return { rows }
  })
}
