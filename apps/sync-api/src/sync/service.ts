/**
 * Sync-group business logic and SQL — helpers and query bodies used by `/api/v1/sync/*`.
 * HTTP (body limits, RBAC gates, problem mapping) stays in `./routes.js` (the `facility/` pattern).
 */
import type pg from 'pg'
import type {
  AccessAuditEvent,
  EntityKind,
  PurgeFeedPage,
  PermissionOverrides,
  ReviewReason,
  SyncReviewDismissResponse,
  SyncReviewListResponse,
  SyncStatusResponse,
  SyncSummaryResponse,
  TelemetryCountersResponse,
  WriteOp,
} from '@kenelafia/api-contract'
import {
  canReadEntity,
  isSyncableEntityKind,
  isTelemetrySafetyRule,
  isValidAuditEvent,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { insertAccessAuditRow } from '../audit/accessAuditDigest.js'
import { withTenant } from '../db/db.js'
import { ensureSiteIdentity } from '../sites/siteIdentity.js'
import { decryptPayload, encryptField } from '../crypto/payloadCrypto.js'
import { errorCode, errorName, log } from '../runtime/observability.js'
import { purgeAttachmentObjectsForSite } from '../storage/attachmentPurge.js'
import { emitIntegrationEvent } from '../integrations/service.js'

/**
 * Decrypt a pull page's stored rows, or THROW on the first that will not decrypt.
 *
 * Deliberately has no fallback. A caller that filtered out an unreadable row — wrong key, tampered
 * ciphertext, cleartext left by a bug — would let it simply vanish from the response: the client
 * cannot tell a short page from a complete one, so it caches the gap, and `nextSinceHlc` advances
 * past the row, never offering it again. That is silent, permanent data loss on a medical record. An
 * allergy that disappears quietly is worse than a pull that fails loudly.
 */
export function decryptEntityPayloads(
  siteId: string,
  raws: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  // ONE keyring resolution for the whole page, not one per row. `requirePayloadKeyring()` re-reads
  // the boot secret files (up to 5 `readFileSync` + a Zod parse) on every call; doing it per row
  // would cost thousands of syscalls per 500-row pull page on the hot path. The keyring is
  // process-global boot config — site-independent and unchanged after start — so one resolution
  // serves every row; the per-site key is still derived per row from `siteId` inside
  // `decryptPayload`. Same fail-loud contract: the first unreadable row throws (see the note above).
  const keyring = requirePayloadKeyring()
  return raws.map((raw) => decryptPayload(keyring, siteId, raw))
}

/**
 * Erase the store objects of attachments whose DELETE tombstone landed in a push.
 *
 * Runs AFTER the batch transaction commits — an S3 delete is not transactional, so doing it inside
 * would risk erased bytes with an un-recorded tombstone on rollback. Best-effort per object: a
 * failure is logged and counted (never fatal to the HTTP response — the tombstone already landed),
 * and the `attachment_objects` row is kept as a marker a future reconciliation can retry.
 * Idempotent, so a re-pushed or concurrent delete is harmless. RGPD Art. 17: a deleted attachment's
 * bytes must actually leave the server.
 */
export async function purgeAttachmentObjects(
  pool: pg.Pool,
  siteId: string,
  attachmentIds: string[],
): Promise<{ erased: number; failed: number }> {
  // Bounded concurrency + one batch DB delete, shared with the on-demand erasure path.
  // This push purge is best-effort by design — the tombstone already committed,
  // so a store the delete could not reach is NOT surfaced as a client-facing failure. It is logged
  // instead: a store-down at push time leaves the `attachment_objects` row as a marker with no
  // automatic re-purge today (`purgeExpiredTombstones` strips PHI, it does not touch object bytes),
  // so the count must at least be observable rather than silently zero (a residual named).
  const { purged, failed, unreachable } = await purgeAttachmentObjectsForSite(
    pool,
    siteId,
    attachmentIds,
  )
  if (failed > 0) log('warn', 'attachment_object_purge_failed', { siteId, failed })
  if (unreachable > 0) log('warn', 'attachment_object_purge_unreachable', { siteId, unreachable })
  return { erased: purged, failed }
}

export interface AccessAuditAuth {
  siteId: string
  deviceId: string
  userId: string | null
}

export interface AccessAuditInsertResult {
  accepted: number
  rejected: number
  failed: number
  unattested: number
}

/**
 * Persist an access-audit batch under the tenant. Counts mirror the route contract:
 * `accepted` / `rejected` / `failed` / `unattested`.
 */
export async function insertAccessAuditBatch(
  pool: pg.Pool,
  auth: AccessAuditAuth,
  events: AccessAuditEvent[],
  /**
   * When set (person JWT present), `authoritative_user_id` is this value: it becomes the
   * attester every event is measured against. Events whose `userId` disagrees are STORED and
   * labelled `mismatch` (counted in `unattested`), never dropped: a regulatory
   * journal labels foreign authorship instead of erasing it.
   */
  opts?: { authoritativeUserId?: string; sessionId?: string | null },
): Promise<AccessAuditInsertResult> {
  let accepted = 0
  let rejected = 0 // PERMANENT: malformed shape — this event can never be stored.
  let failed = 0 // TRANSIENT: a DB error — the client should re-send (idempotent by id).
  let unattested = 0
  const personUserId = opts?.authoritativeUserId
  /** First-time break-glass inserts only — retries must not re-notify. */
  const breakGlassToNotify: {
    auditId: string
    /** Who the server proved present; null when the device has no bound user and no session. */
    actorUserId: string | null
    /** Who the workstation SAYS opened the record — the client's claim, labelled as such. */
    declaredUserId: string
    attestation: 'attested' | 'unbound' | 'mismatch'
    targetId?: string
    at: string
  }[] = []
  await withTenant(pool, auth.siteId, async (client) => {
    // One keyring for the whole batch, not one per event — same boot-config-is-process-global
    // reasoning as the pull page; the per-site field key is still derived per row inside
    // `encryptField`.
    const keyring = requirePayloadKeyring()
    for (const ev of events) {
      // Deterministic rejection of malformed events: a bad UUID or unparseable timestamp never
      // reaches the INSERT, so it cannot abort the batch transaction.
      if (!isValidAuditEvent(ev)) {
        rejected++
        continue
      }
      /**
       * Identity attestation — LABEL a well-formed event, never drop it. The server knows who is
       * proven present (the person-JWT subject, else the device's bound user) and labels whether the
       * entry's declared author agrees — `attested`, `unbound`, or `mismatch`.
       *
       * This is a REGULATORY access journal on shared, intermittently-connected workstations: a
       * clinician's reads routinely flush only after logout, under the next person's session.
       * Rejecting those would erase the previous user's access trail — a hole exactly where a
       * regulator needs a record, and it would discard the evidence of a genuine forgery instead of
       * surfacing it. Storing the event as `mismatch` keeps the journal complete, while a real forgery
       * still shows up as a mismatch spike the admin panel exposes. Only malformed events are
       * rejected (the shape check above) — those can never be stored at all.
       */
      const authoritative = personUserId ?? auth.userId ?? null
      const attestation = !authoritative
        ? 'unbound'
        : ev.userId === authoritative
          ? 'attested'
          : 'mismatch'
      try {
        // SAVEPOINT per event: an INSERT that still errors despite the shape check rolls
        // back only ITSELF, leaving the surrounding transaction usable for the rest of the batch.
        // Without it, one failure aborted the whole transaction and the COMMIT silently became a
        // ROLLBACK — every already-`accepted` row was lost while the route answered 200.
        await client.query('SAVEPOINT audit_ev')
        // Row + tamper digest, atomically, via the single owner of that pair. A
        // conflicting re-send returns null (its digest already exists) — still `accepted` below,
        // idempotent by id. If either write throws, the ROLLBACK takes the audit row with it.
        const stored = await insertAccessAuditRow(client, {
          id: ev.id,
          siteId: auth.siteId,
          deviceId: auth.deviceId,
          userId: ev.userId,
          userIdAttested: attestation,
          // Server-established author: person JWT sub when present, else the user bound
          // to the device token. NULL when the device has no user binding.
          authoritativeUserId: authoritative,
          action: ev.action,
          targetType: ev.targetType ?? null,
          targetId: ev.targetId ?? null,
          emergency: ev.emergency === true,
          // The break-glass justification is free-text PHI — encrypt it at rest with the same
          // per-site key as every other clinical field.
          reason: encryptField(keyring, auth.siteId, ev.reason ?? null),
          at: ev.at,
          sessionId: opts?.sessionId ?? null,
          requestId: ev.id,
        })
        await client.query('RELEASE SAVEPOINT audit_ev')
        accepted++
        // Notify only on a NEW row: ON CONFLICT DO NOTHING returns null (idempotent re-send).
        if (stored && ev.action === 'break-glass') {
          // The receiver acts on a person (a supervisor calls them, a review opens on them), so the
          // actor is the one the server proved — the person-session subject, else the device's
          // bound user — never the id the event declares. A `mismatch` event names a colleague the
          // server did not see; reporting that id as the actor would accuse the wrong person.
          breakGlassToNotify.push({
            auditId: ev.id,
            actorUserId: authoritative,
            declaredUserId: ev.userId,
            attestation,
            ...(ev.targetId ? { targetId: ev.targetId } : {}),
            at: ev.at,
          })
        }
        if (attestation !== 'attested') unattested++
        if (attestation === 'mismatch') {
          // Counted AND logged: on a shared workstation a deferred flush under the next person's
          // session is routine, and a workstation forging a read attributed to a colleague looks
          // identical. Only a human comparing volume and pattern can tell — which requires that the
          // event be visible at all. No PHI here, only ids and an action code. Reachable with a
          // person JWT too now: the event is stored under this label, not rejected.
          log('warn', 'audit_identity_mismatch', {
            siteId: auth.siteId,
            deviceId: auth.deviceId,
            action: ev.action,
          })
        }
      } catch (err) {
        // Non-fatal — an audit batch must not bring sync down — but COUNTED as `failed` (transient),
        // separate from `rejected` (permanent), so the client knows to RETRY rather than drop it.
        await client.query('ROLLBACK TO SAVEPOINT audit_ev')
        failed++
        log('warn', 'audit_insert_skipped', { error: errorName(err), code: errorCode(err) })
      }
    }
  })
  // After the audit transaction commits: ids and times only — never the justification (PHI).
  // `actorUserId` is present only when the server established an author (`attestation` says how
  // that author relates to `declaredUserId`, the workstation's claim).
  for (const bg of breakGlassToNotify) {
    const data: Record<string, string> = {
      auditId: bg.auditId,
      declaredUserId: bg.declaredUserId,
      attestation: bg.attestation,
      at: bg.at,
    }
    if (bg.actorUserId) data.actorUserId = bg.actorUserId
    if (bg.targetId) data.targetId = bg.targetId
    await emitIntegrationEvent(pool, auth.siteId, 'break_glass.opened', data)
  }
  return { accepted, rejected, failed, unattested }
}

export async function listTelemetryCounters(
  pool: pg.Pool,
  siteId: string,
): Promise<TelemetryCountersResponse> {
  return withTenant(pool, siteId, async (client) => {
    const rows = await client.query<{
      day: string
      code: string
      module: string
      role: string
      error_name: string
      count: string
    }>(
      `SELECT day::text AS day, code, module, role, error_name, SUM(count)::text AS count
           FROM client_telemetry
          WHERE day >= (CURRENT_DATE - INTERVAL '30 days')
          GROUP BY day, code, module, role, error_name
          ORDER BY day DESC, SUM(count) DESC
          LIMIT 500`,
    )
    // The prescription alerts per rule, over the same 30 days and every workstation: the override
    // rate of one rule is read against how often that rule blocked. A workstation older than the
    // rule dimension counts under '-', which says nothing about a rule and is left out.
    const rules = await client.query<{
      rule: string
      blocked: string
      overridden: string
      warned: string
    }>(
      `SELECT rule,
              COALESCE(SUM(count) FILTER (WHERE code = 'prescription.safety_blocked'), 0)::text AS blocked,
              COALESCE(SUM(count) FILTER (WHERE code = 'prescription.safety_overridden'), 0)::text AS overridden,
              COALESCE(SUM(count) FILTER (WHERE code = 'prescription.safety_warning'), 0)::text AS warned
         FROM client_telemetry
        WHERE day >= (CURRENT_DATE - INTERVAL '30 days')
          AND rule <> '-'
          AND code IN ('prescription.safety_blocked', 'prescription.safety_overridden',
                       'prescription.safety_warning')
        GROUP BY rule
        ORDER BY rule`,
    )
    return {
      counters: rows.rows.map((r) => ({
        day: r.day,
        code: r.code,
        module: r.module,
        role: r.role,
        errorName: r.error_name,
        count: Number(r.count),
      })),
      // The column holds only what the validator accepted; the guard keeps the type honest.
      safetyRules: rules.rows.flatMap((r) =>
        isTelemetrySafetyRule(r.rule)
          ? [
              {
                rule: r.rule,
                blocked: Number(r.blocked),
                overridden: Number(r.overridden),
                warned: Number(r.warned),
              },
            ]
          : [],
      ),
    }
  })
}

export async function getSyncStatus(
  pool: pg.Pool,
  siteId: string,
  deviceId: string,
  /**
   * `countsForRole`: the role the facility-wide counters are filtered for, or absent for none at
   * all. The route sets it only for `admin:sync` with a verified person session.
   * `overrides`: that user's live UserPolicy exceptions — same gate as `/entities` and `/summary`.
   */
  opts: { countsForRole?: string | null; overrides?: PermissionOverrides } = {},
): Promise<SyncStatusResponse> {
  return withTenant(pool, siteId, async (client) => {
    const entityCounts: Record<string, number> = {}
    let reviewCount = 0
    // Facility-wide tallies are an admin surface: every workstation only needs identity + its
    // own lastSyncAt (divergence gate, sync badge). Emitting Patient/Encounter counts to any
    // enrolled device was an unnecessary inventory of the whole establishment.
    if (opts.countsForRole !== undefined) {
      const role = opts.countsForRole
      const counts = await client.query<{ entity_type: string; count: string }>(
        'SELECT entity_type, COUNT(*)::text AS count FROM entities WHERE site_id = $1 GROUP BY entity_type',
        [siteId],
      )
      for (const row of counts.rows) {
        // The same filter as /summary: a kind this build does not replicate, or one this role may
        // not read, is not counted for it either.
        if (
          !isSyncableEntityKind(row.entity_type) ||
          !canReadEntity(role, row.entity_type, opts.overrides)
        ) {
          continue
        }
        entityCounts[row.entity_type] = Number(row.count)
      }

      const review = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM sync_review WHERE site_id = $1',
        [siteId],
      )
      reviewCount = Number(review.rows[0]?.count ?? 0)
    }
    // `devices` carries no RLS: the site predicate is what keeps this read on the tenant's own row.
    const device = await client.query<{ last_sync_at: Date | null; accepted_changes: string }>(
      'SELECT last_sync_at, accepted_changes FROM devices WHERE id = $1 AND site_id = $2',
      [deviceId, siteId],
    )
    const own = device.rows[0]?.accepted_changes

    // Instance identity — read inside the tenant transaction, so it reflects the same
    // snapshot as the device row rather than a value another batch has already moved.
    const identity = await ensureSiteIdentity(client, siteId)

    return {
      siteId,
      entityCounts,
      reviewCount,
      lastSyncAt: device.rows[0]?.last_sync_at?.toISOString() ?? null,
      serverTime: new Date().toISOString(),
      ...identity,
      ...(own === undefined ? {} : { deviceAcceptedChanges: Number(own) }),
    } satisfies SyncStatusResponse
  })
}

/**
 * The site's highest `updated_at_hlc` and last `change_seq` per readable entity type, plus its
 * highest purge seq. A workstation that pulls by number (ADR 0006) compares `maxSeqByType`.
 *
 * This is the server half of the "skip unchanged types" optimisation: the client hits it ONCE per
 * cycle and then pulls only the kinds whose max is beyond its cursor, instead of one GET per kind.
 *
 * Two guarantees make skipping safe rather than lossy:
 * - The GROUP-BY MAX is exact at query time and the client compares it with the same `>` the pull
 *   route's `WHERE updated_at_hlc > $cursor` uses, so a kind is skipped only when a real pull would
 *   have returned nothing. Data written between this probe and the pull is caught next cycle (its
 *   max rises) — a bounded latency, never a loss.
 * - The map is filtered by `canReadEntity`, the EXACT gate `/entities/:entityType`
 *   enforces, so it can never advertise a kind the pull route would 403; a role that may not read a
 *   kind simply does not see it here and never asks for it. `role = null` (device enrolled without a
 *   user session) therefore gets only the non-PHI kinds it is allowed — fail-closed, like the pull
 *   route. Per-user UserPolicy exceptions apply the same way as on write.
 *
 * The `(site_id, entity_type, updated_at_hlc)` index serves the GROUP BY without a
 * sort; the purge max rides the `(site_id, seq)` index.
 */
export async function getSyncSummary(
  pool: pg.Pool,
  siteId: string,
  role: string | null,
  overrides?: PermissionOverrides,
): Promise<SyncSummaryResponse> {
  return withTenant(pool, siteId, async (client) => {
    const maxima = await client.query<{ entity_type: string; max_hlc: string; max_seq: string }>(
      `SELECT entity_type, MAX(updated_at_hlc) AS max_hlc, MAX(change_seq)::text AS max_seq
         FROM entities
        WHERE site_id = $1
        GROUP BY entity_type`,
      [siteId],
    )
    const maxHlcByType: Partial<Record<EntityKind, string>> = {}
    const maxSeqByType: Partial<Record<EntityKind, number>> = {}
    for (const row of maxima.rows) {
      // Only kinds this build replicates AND this role may read reach the client. A stored kind that
      // is no longer syncable (a boundary tightened after it was written) stays invisible here, the
      // same way `/entities/:type` refuses to serve it (see the replication-scope guard in routes).
      if (!isSyncableEntityKind(row.entity_type)) continue
      if (!canReadEntity(role, row.entity_type, overrides)) continue
      maxHlcByType[row.entity_type] = row.max_hlc
      maxSeqByType[row.entity_type] = Number(row.max_seq)
    }

    const purge = await client.query<{ max_seq: string }>(
      'SELECT COALESCE(MAX(seq), 0)::text AS max_seq FROM entity_purges WHERE site_id = $1',
      [siteId],
    )

    return {
      maxHlcByType,
      maxSeqByType,
      maxPurgeSeq: Number(purge.rows[0]?.max_seq ?? 0),
      serverTime: new Date().toISOString(),
    } satisfies SyncSummaryResponse
  })
}

export async function listSyncReview(pool: pg.Pool, siteId: string): Promise<SyncReviewListResponse> {
  return withTenant(pool, siteId, async (client) => {
    const rows = await client.query<{
      change_id: string
      entity_type: string
      entity_id: string
      op: string
      reason: string
      device_label: string | null
      created_at: Date
    }>(
      // Metadata columns, never `payload` — it is an opaque encrypted envelope.
      `SELECT r.change_id, r.entity_type, r.entity_id, r.op,
                r.reason, d.label AS device_label, r.created_at
         FROM sync_review r
         LEFT JOIN devices d ON d.id = r.device_id AND d.site_id = r.site_id
         WHERE r.site_id = $1
         ORDER BY r.created_at DESC
         LIMIT 200`,
      [siteId],
    )
    const items = rows.rows.map((r) => ({
      changeId: r.change_id,
      entityType: r.entity_type as EntityKind,
      entityId: r.entity_id,
      op: r.op as WriteOp,
      reason: r.reason as ReviewReason,
      deviceLabel: r.device_label,
      createdAt: r.created_at.toISOString(),
    }))
    return { items, serverTime: new Date().toISOString() } satisfies SyncReviewListResponse
  })
}

export async function dismissSyncReview(
  pool: pg.Pool,
  siteId: string,
  changeId: string,
): Promise<SyncReviewDismissResponse> {
  return withTenant(pool, siteId, async (client) => {
    const res = await client.query('DELETE FROM sync_review WHERE change_id = $1 AND site_id = $2', [
      changeId,
      siteId,
    ])
    return {
      dismissed: res.rowCount ?? 0,
      serverTime: new Date().toISOString(),
    } satisfies SyncReviewDismissResponse
  })
}

export async function pullEntityRows(
  pool: pg.Pool,
  siteId: string,
  entityType: EntityKind,
  sinceHlc: string | undefined,
  limit: number,
): Promise<{ id: string; payload: Record<string, unknown>; updated_at_hlc: string }[]> {
  // `ORDER BY updated_at_hlc` — the `, id` tiebreaker makes the page order TOTAL and deterministic.
  // `updated_at_hlc` is globally unique per site by construction (it embeds the device id and a
  // per-device monotonic counter — see packages/core hlcToString), so a legitimate client never
  // produces two rows with the same stamp and the strict `> $cursor` watermark cannot skip anything.
  // The tiebreaker removes the pull's reliance on that un-enforced invariant for ordering STABILITY:
  // without it, PostgreSQL returns tied rows in heap order, which is arbitrary. Residual: a client
  // that FORGES two changes with an identical HLC could still contrive a same-stamp pair straddling
  // a 500-row page boundary and have the strict cursor skip one — closing that needs a composite
  // (hlc,id) keyset cursor threaded through the client's persisted watermark too, disproportionate
  // to a self-inflicted, multiply-guarded edge.
  //
  // The row shape is spelled inline at both call sites, not factored into a named type: the
  // dbSchema nullability guard reads the `query<{…}>` literal to cross-check each column against
  // the catalog, and a named type argument is invisible to it (a guard that goes
  // blind on a refactor). The two SQL branches already duplicate the query, so the shape follows.
  return withTenant(pool, siteId, async (client) => {
    const res = sinceHlc
      ? await client.query<{ id: string; payload: Record<string, unknown>; updated_at_hlc: string }>(
          `SELECT id, payload, updated_at_hlc FROM entities
             WHERE site_id = $1 AND entity_type = $2 AND updated_at_hlc > $3
             ORDER BY updated_at_hlc, id
             LIMIT $4`,
          [siteId, entityType, sinceHlc, limit],
        )
      : await client.query<{ id: string; payload: Record<string, unknown>; updated_at_hlc: string }>(
          `SELECT id, payload, updated_at_hlc FROM entities
             WHERE site_id = $1 AND entity_type = $2
             ORDER BY updated_at_hlc, id
             LIMIT $3`,
          [siteId, entityType, limit],
        )
    return res.rows
  })
}

/**
 * The records whose last change came after number `sinceSeq` (0 for all), in the order the server
 * accepted them (ADR 0006). Numbers are unique in a facility and committed in order, so `> sinceSeq`
 * skips nothing, however late a change was sent.
 */
export async function pullEntityRowsBySeq(
  pool: pg.Pool,
  siteId: string,
  entityType: EntityKind,
  sinceSeq: number,
  limit: number,
): Promise<{ id: string; payload: Record<string, unknown>; change_seq: string }[]> {
  return withTenant(pool, siteId, async (client) => {
    // `entities.change_seq`, the number: a bare `change_seq` is the text selected below, and as text
    // 10 comes before 9.
    const { rows } = await client.query<{
      id: string
      payload: Record<string, unknown>
      change_seq: string
    }>(
      `SELECT id, payload, change_seq::text AS change_seq FROM entities
         WHERE site_id = $1 AND entity_type = $2 AND change_seq > $3
         ORDER BY entities.change_seq
         LIMIT $4`,
      [siteId, entityType, sinceSeq, limit],
    )
    return rows
  })
}

/**
 * The purge SELECT itself, on a caller-supplied tenant client.
 *
 * Split out so a caller that must journal the read ATOMICALLY with it (the warehouse mount)
 * can run both inside one transaction, without a second copy of this query: the ORDER BY note
 * below is the kind of fix that must never exist twice.
 */
async function pullPurgeRowsIn(
  client: pg.PoolClient,
  siteId: string,
  since: number,
  limit: number,
): Promise<{ seq: string; entity_type: string; entity_id: string }[]> {
  const res = await client.query<{ seq: string; entity_type: string; entity_id: string }>(
    // ORDER BY the QUALIFIED column, not the `seq::text` output alias: `ORDER BY seq` would bind to
    // the text alias and sort LEXICOGRAPHICALLY, so the moment seq crosses a power of ten (999→1000)
    // the order inverts ('1000' < '999') and, under the LIMIT, the cursor skips rows — an erased
    // entity would never reach the workstation and the subject's PHI would survive. WHERE already
    // compares the numeric column; the sort must match it.
    `SELECT seq::text AS seq, entity_type, entity_id FROM entity_purges
       WHERE site_id = $1 AND seq > $2
       ORDER BY entity_purges.seq
       LIMIT $3`,
    [siteId, since, limit],
  )
  return res.rows
}

/**
 * Parse a purge-feed `since` cursor. A malformed cursor must REFUSE, never silently restart from
 * 0 — that would be a full re-delete sweep on every consumer. SINGLE parser for both mounts of
 * the feed (workstation `/sync/purges` and warehouse `/data/purges`): a cursor fix landing on one
 * copy and missing the other must have no second copy to miss.
 */
export function parsePurgeSince(raw: string | undefined): { ok: true; value: number } | { ok: false } {
  const trimmed = raw?.trim()
  const since = trimmed === undefined || trimmed === '' ? 0 : Number(trimmed)
  if (!Number.isSafeInteger(since) || since < 0) return { ok: false }
  return { ok: true, value: since }
}

/** A purge-feed page before the route stamps `serverTime` — the contract's {@link PurgeFeedPage}. */
export type PurgeFeedPageBody = Omit<PurgeFeedPage, 'serverTime'>

/**
 * One page of the purge feed — the exact response body BOTH mounts serve (minus `serverTime`,
 * stamped by the route). `nextSince` present only when the page was full: consumers keep pulling
 * while it is. Client-scoped variant, so the warehouse mount can journal in the same transaction.
 */
export async function purgeFeedPageIn(
  client: pg.PoolClient,
  siteId: string,
  since: number,
  limit: number,
): Promise<PurgeFeedPageBody> {
  const rows = await pullPurgeRowsIn(client, siteId, since, limit)
  return {
    purges: rows.map((r) => ({
      seq: Number(r.seq),
      entityType: r.entity_type,
      entityId: r.entity_id,
    })),
    nextSince: rows.length === limit && rows.length > 0 ? Number(rows[rows.length - 1].seq) : undefined,
  }
}

export async function purgeFeedPage(
  pool: pg.Pool,
  siteId: string,
  since: number,
  limit: number,
): Promise<PurgeFeedPageBody> {
  return withTenant(pool, siteId, (client) => purgeFeedPageIn(client, siteId, since, limit))
}
