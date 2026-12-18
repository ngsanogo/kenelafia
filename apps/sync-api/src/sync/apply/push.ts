import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  applyChange,
  isSyncableEntityKind,
  isUuidV4,
  moduleDisabledReason,
  outcomeToAck,
  payloadInvariantViolation,
  type PushChangesRequest,
  type PushChangesResponse,
  type ReviewReason,
  type WireChange,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring, requirePayloadSecret } from '../../config.js'
import { insertAccessAuditRow, sanitizeChangedFields } from '../../audit/accessAuditDigest.js'
import { bumpAcceptedChanges, ensureSiteIdentity, lockFacilityWrites } from '../../sites/siteIdentity.js'
import { ServerHlcClock } from '../serverHlc.js'
import {
  MUTATION_AUDIT_KINDS,
  mutationAuditAction,
  PushPreconditionError,
  type ApplyBatchResult,
  type ApplyPushAuditContext,
} from './types.js'
import { loadErasedKeys, loadErasedSubjects, loadEntitiesBatch } from './load.js'
import { advanceWatermarkIfStalled, saveEntity } from './persist.js'
import {
  heldPolicedValues,
  loadAccounts,
  loadUserOverrides,
  patientChangeForRole,
  preloadKnownAuthors,
  touchesUserAccount,
  writeAuthzReason,
} from './authz.js'
import { createSyncLedgerBuffer, findDuplicateChangeIds } from './ledger.js'
import {
  authorReviewReason,
  erasureReason,
  implausibleHlcReason,
  loadSiteModuleFlags,
  logInvalidPayload,
} from './gates.js'

export async function applyPushBatch(
  client: pg.PoolClient,
  siteId: string,
  deviceId: string,
  body: PushChangesRequest,
  role: string | null,
  /** The authenticated session user (auth.userId). Its exceptions weigh on this batch's writes. */
  userId: string | null,
  auditCtx?: ApplyPushAuditContext,
): Promise<ApplyBatchResult> {
  if (body.siteId !== siteId) {
    throw new PushPreconditionError('site_mismatch')
  }
  if (body.deviceId !== deviceId) {
    throw new PushPreconditionError('device_mismatch')
  }

  // Before any read: what this batch merges into must not change under it.
  await lockFacilityWrites(client, siteId)

  const results: ApplyBatchResult['results'] = []
  const acked: string[] = []
  const purgedAttachmentIds: string[] = []

  // Resolve the at-rest secrets ONCE for the whole batch: both re-read boot secret files on every
  // call (`requirePayloadKeyring` up to five `readFileSync` + a Zod parse; `requirePayloadSecret`
  // one), and the per-change loop below encrypts, hashes and decrypts — so resolving them inside the
  // loop would turn a push batch into O(batch size) synchronous file reads on the write path. They
  // are process-global boot config, unchanged after start; the per-site key derivation still runs
  // per row.
  const keyring = requirePayloadKeyring()
  const payloadSecret = requirePayloadSecret()
  // Resolve the pushing session's exceptions ONCE for the whole batch (like the keyring): the
  // session user is fixed for a push, and their exceptions are set by an admin in an EARLIER sync, so
  // they are already stored. Gates every write in the loop via `writeAuthzReason`.
  const sessionOverrides = await loadUserOverrides(client, siteId, userId, keyring)
  // Resolve module flags ONCE per batch: the site's entitlements do not change
  // mid-push. A disabled-module write is parked `module_disabled` — the browser already
  // hides those screens, but `/push` is directly callable.
  const moduleFlags = await loadSiteModuleFlags(client, siteId)

  function sortChangesForApply(changes: WireChange[]): WireChange[] {
    const priority = (c: WireChange): number => {
      if (c.entityType === 'User' && c.op === 'create') return 0
      if (c.entityType === 'UserPolicy') return 1
      return 2
    }
    return [...changes].sort((a, b) => priority(a) - priority(b))
  }

  const sorted = sortChangesForApply(body.changes)
  const duplicateIds = await findDuplicateChangeIds(
    client,
    siteId,
    sorted.map((c) => c.changeId),
  )
  const knownAuthors = await preloadKnownAuthors(
    client,
    siteId,
    sorted.map((c) => c.authorId),
  )

  const entityKeys = sorted
    .filter((c) => !duplicateIds.has(c.changeId))
    .map((c) => ({ entityType: c.entityType, entityId: c.entityId }))
  const entityCache = await loadEntitiesBatch(client, siteId, entityKeys, keyring)
  // The account of every `User` whose role or activation this batch touches — what a change is
  // measured against (`User.role`, `User.deletedAt` in PRIVILEGED_FIELD_RULES). Usually empty:
  // only account writes carry them.
  const accounts = await loadAccounts(
    client,
    siteId,
    sorted.filter(touchesUserAccount).map((c) => c.entityId),
  )
  const erasedKeys = await loadErasedKeys(client, siteId, entityKeys)
  // Subject-level erasure blocklist (Art. 17 durability): a NEW-id record referencing an already
  // forgotten patient escapes the same-id `erasedKeys` guard, so also refuse any change whose merged
  // subject is an erased patient. Fail-closed — a query error aborts the whole batch.
  const erasedSubjects = await loadErasedSubjects(client, siteId)

  // One authoritative timestamp for the whole batch's future-bound check (the SERVER clock — the
  // pushing client's is the one we cannot trust). See implausibleHlcReason / isAdoptableWireHlc.
  const nowMillis = Date.now()

  // Per-site server HLC issuer for re-stamping applied-but-not-advanced merges. Lazy: it reads
  // the clock only if a bump is actually needed. The row is already locked (`lockFacilityWrites`).
  const serverHlc = new ServerHlcClock(client, siteId)
  // One multi-row INSERT per ledger table at the end of the loop — not one round-trip per change.
  const ledger = createSyncLedgerBuffer(client, siteId, deviceId, keyring, payloadSecret)

  /**
   * Why a change may not touch storage, or `null` when it may. The first refusal parks the change
   * in `sync_review` — never a 400: one bad change must not fail the well-formed ones travelling
   * with it. The ORDER is load-bearing:
   *  - Properties of the change itself come first (replication scope, payload shape), so a terminal
   *    defect is reported before anything retryable.
   *  - Authorization comes before `module_disabled`, which is RETRYABLE: requeue re-checks only the
   *    client-chosen `authorId`, so parking a privileged-field forgery as `module_disabled` would let
   *    it apply once the module returned.
   *  - HLC plausibility and erasure do not depend on who pushes; the author gate comes last.
   */
  const parkReason = (change: WireChange): ReviewReason | null => {
    // The replication scope is a SERVER rule: `/push` is directly callable, and a kind whose merge
    // semantics are unbuilt must not be stored. `DebugRecord` is the local-only kind.
    if (!isSyncableEntityKind(change.entityType)) return 'not_replicated'

    // The CONTENT of the patch, not just its envelope: `validateWireChange` stops at "a plain
    // object", so a `Prescription` whose `lines` is a string would otherwise be stored. Structure
    // only — interaction and allergy findings are advisory, the prescriber may overrule them.
    const invariant = payloadInvariantViolation(change)
    if (invariant) {
      // Field PATH and code only — never the value: this line reaches the log.
      logInvalidPayload(change, invariant)
      return 'invalid_payload'
    }

    // Server-side RBAC on the entity type and on privileged fields, against the role of the
    // authenticated session (read from `facility_users` on this request, unforgeable). `authorId`
    // in the payload is client-chosen and never consulted here. A session whose account row is gone
    // has `role = null` and may write only the ungated kinds.
    const authzReason = writeAuthzReason(
      role,
      sessionOverrides,
      change,
      heldPolicedValues(
        change,
        accounts,
        entityCache.get(`${change.entityType}:${change.entityId}`) ?? null,
      ),
      userId,
    )
    if (authzReason) return authzReason

    // A write to a module the site has disabled must not fan out. Retryable: it applies once the
    // operator enables the module (requeue re-checks the author's current role).
    const moduleReason = moduleDisabledReason(change.entityType, moduleFlags)
    if (moduleReason) return moduleReason

    // A malformed or implausibly-future HLC would sort above every legitimate stamp forever:
    // uncorrectable data and frozen pull cursors on every workstation.
    const hlcReason = implausibleHlcReason(change, nowMillis)
    if (hlcReason) return hlcReason

    const erased = erasureReason(change, erasedKeys, erasedSubjects)
    if (erased) return erased

    return authorReviewReason(change, knownAuthors)
  }

  for (const change of sorted) {
    // Dedup first: an already-recorded change keeps the verdict it got the first time. Re-deciding
    // it would re-INSERT into the received ledger, whose change_id is a primary key.
    if (duplicateIds.has(change.changeId)) {
      results.push({ changeId: change.changeId, outcome: 'duplicate' })
      acked.push(change.changeId)
      continue
    }

    const reason = parkReason(change)
    if (reason) {
      ledger.review(change, reason)
      ledger.received(change, 'review')
      results.push({ changeId: change.changeId, outcome: 'review', reason })
      continue
    }

    const cacheKey = `${change.entityType}:${change.entityId}`
    const existing = entityCache.get(cacheKey) ?? null
    const applied = applyChange({
      existing,
      change: patientChangeForRole(role, change, sessionOverrides),
    })

    // An edit of a record this server does not hold is not parked: nothing is recorded, and the
    // workstation sends it again later (ADR 0020). After a restore, a colleague's creation can come
    // back after an edit of it; parked, the edit waited for someone to replay it by hand.
    if (applied.outcome === 'review' && applied.reason === 'update_without_base') {
      results.push({ changeId: change.changeId, outcome: 'deferred', reason: applied.reason })
      continue
    }

    if (applied.outcome === 'applied') {
      const next = await advanceWatermarkIfStalled(serverHlc, existing, applied.next, nowMillis)
      await saveEntity(client, siteId, change.entityType, change.entityId, next, keyring)
      entityCache.set(cacheKey, next)
      // A replicated Attachment tombstone must erase the object from the store, not only the
      // metadata. Collected here, purged by the caller after COMMIT (S3 is not transactional).
      if (change.entityType === 'Attachment' && change.op === 'delete') {
        purgedAttachmentIds.push(change.entityId)
      }
      // Durable mutation trail for dossiers / questionnaires / responses: same
      // transaction as saveEntity — a write cannot land without its journal row (and the reverse).
      if (MUTATION_AUDIT_KINDS.has(change.entityType)) {
        const author = change.authorId
        const authoritative = auditCtx?.authoritativeUserId ?? userId
        const attestation = !authoritative
          ? 'unbound'
          : author === authoritative
            ? 'attested'
            : 'mismatch'
        const audit = await insertAccessAuditRow(client, {
          id: randomUUID(),
          siteId,
          deviceId,
          userId: author,
          userIdAttested: attestation,
          authoritativeUserId: authoritative,
          action: mutationAuditAction(change.op),
          targetType: change.entityType,
          targetId: change.entityId,
          emergency: false,
          reason: null,
          at: change.wallClock || new Date().toISOString(),
          actorKind: 'user',
          sessionId: auditCtx?.sessionId ?? null,
          requestId: change.changeId,
          changedFields: sanitizeChangedFields(change.changedFields),
        })
        // Fail-closed: a missing journal row must roll back the entity write. insertAccessAuditRow
        // returns null only on ON CONFLICT (duplicate id) — we mint a fresh UUID, so null here is
        // anomalous and must not leave an unaudited mutation.
        if (!audit) {
          throw new Error('access_audit_mutation_insert_conflict')
        }
      }
    }
    if (applied.outcome === 'review') {
      ledger.review(change, applied.reason)
    }

    if (change.entityType === 'User' && isUuidV4(change.entityId)) {
      knownAuthors.add(change.entityId)
    }

    ledger.received(change, applied.outcome)
    results.push({
      changeId: change.changeId,
      outcome: applied.outcome,
      reason: applied.reason,
    })
    if (outcomeToAck(applied.outcome)) acked.push(change.changeId)
  }

  await ledger.flush()

  // Write back the advanced server clock (no-op if no row needed a bump), same transaction as the
  // changes so the clock and the stamps it issued commit or roll back together.
  await serverHlc.persist()

  // What got a lasting verdict: every row of `sync_received`. A duplicate and a deferred change
  // wrote nothing.
  const recorded = results.filter((r) => r.outcome !== 'duplicate' && r.outcome !== 'deferred').length

  // Named by site too: `devices` carries no RLS, and the tenant role may write these two columns.
  const device = await client.query<{ accepted_changes: string }>(
    `UPDATE devices SET last_sync_at = now(), accepted_changes = accepted_changes + $3
      WHERE id = $1 AND site_id = $2
      RETURNING accepted_changes`,
    [deviceId, siteId, recorded],
  )

  /**
   * Instance identity: count every change that got a DURABLE verdict in this batch — i.e. every
   * row that lands in `sync_received` (flushed once at the end of the loop). Parked ones count:
   * they are just as lost in a restore, and this number exists to detect loss, not to grade
   * outcomes. A duplicate wrote nothing, so counting it would let a replaying client inflate the
   * mark and manufacture a phantom rollback for everyone else; a deferred one comes back later.
   *
   * Same transaction as the changes themselves, deliberately: a counter that could rise without
   * them landing — or the reverse — would both invent rollbacks and miss real ones.
   */
  await bumpAcceptedChanges(client, siteId, recorded)

  // Read back in this transaction, under the facility's lock: the counts the workstation records
  // with its acknowledgement include this batch, and no other batch has moved them.
  const site = await ensureSiteIdentity(client, siteId)
  const own = device.rows[0]?.accepted_changes
  const identity = own === undefined ? site : { ...site, deviceAcceptedChanges: Number(own) }

  return { results, acked, purgedAttachmentIds, identity }
}

export function toPushResponse(result: ApplyBatchResult): PushChangesResponse {
  return {
    acked: result.acked,
    results: result.results.map((r) => ({
      changeId: r.changeId,
      outcome: r.outcome,
      reason: r.reason,
    })),
    serverTime: new Date().toISOString(),
    ...result.identity,
  }
}
