import type pg from 'pg'
import {
  applyChange,
  isRetryableReviewReason,
  isSyncableEntityKind,
  moduleDisabledReason,
  payloadInvariantViolation,
  type ApplyOutcome,
  type ReviewReason,
  type SyncReviewRequeueResponse,
  type WireChange,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../../config.js'
import { decryptPayload } from '../../crypto/payloadCrypto.js'
import { lockFacilityWrites } from '../../sites/siteIdentity.js'
import { ServerHlcClock } from '../serverHlc.js'
import { loadErasedKeys, loadErasedSubjects, loadEntitiesBatch } from './load.js'
import { advanceWatermarkIfStalled, saveEntity } from './persist.js'
import {
  authorCurrentRole,
  loadUserOverrides,
  patientChangeForRole,
  preloadKnownAuthors,
  replayRoleReason,
} from './authz.js'
import {
  authorReviewReason,
  erasureReason,
  implausibleHlcReason,
  loadSiteModuleFlags,
  logInvalidPayload,
} from './gates.js'

export type RequeueOutcome =
  | { status: 'not_found' }
  /** The parked reason is deterministic — replaying it would re-derive the same verdict. */
  | { status: 'not_retryable'; reason: ReviewReason }
  | { status: 'done'; result: SyncReviewRequeueResponse }

/**
 * Replay a parked change against the server's *current* state.
 *
 * Runs server-side from the payload in `sync_review` rather than asking the device to re-push,
 * for two reasons:
 *  1. `sync_review` is scoped per site, so the operator triggering the replay is frequently not on
 *     the device that produced the change and has no local copy of it to send.
 *  2. `sync_received` already holds the change id, so any re-push is dedup'd to `duplicate` and
 *     acked — the change would be dropped, not applied.
 *
 * Idempotence is preserved: the ledger row is updated in place (never deleted), so the change id
 * stays known and a concurrent re-push still resolves to `duplicate`.
 */
export async function requeueReviewedChange(
  client: pg.PoolClient,
  siteId: string,
  changeId: string,
): Promise<RequeueOutcome> {
  // Same order as a push: the facility first, so a replay never merges into a stale record.
  await lockFacilityWrites(client, siteId)
  // Lock the row: two operators clicking Retry at once must not both replay the change.
  const { rows } = await client.query<{ reason: string; payload: Record<string, unknown> }>(
    `SELECT reason, payload FROM sync_review
     WHERE change_id = $1 AND site_id = $2
     FOR UPDATE`,
    [changeId, siteId],
  )
  const row = rows[0]
  if (!row) return { status: 'not_found' }

  const reason = row.reason as ReviewReason
  if (!isRetryableReviewReason(reason)) return { status: 'not_retryable', reason }

  // One resolution for this replay: decrypt, the role-gate re-derivation and the final saveEntity
  // all share it, instead of each re-reading the boot secret files.
  const keyring = requirePayloadKeyring()
  const change = decryptPayload(keyring, siteId, row.payload) as unknown as WireChange

  /**
   * Re-park under a new reason and report it. `created_at` stays put — it is when the change was
   * parked, and moving it would show the operator a conflict that looks brand new.
   */
  async function repark(next: ReviewReason): Promise<RequeueOutcome> {
    await client.query('UPDATE sync_review SET reason = $1 WHERE change_id = $2', [next, changeId])
    return {
      status: 'done',
      result: { outcome: 'review', reason: next, serverTime: new Date().toISOString() },
    }
  }

  /**
   * Every gate `/push` applies is re-applied here: a replay is a second write path, and a gate
   * enforced on one path only is not a gate. A change parked for a retryable reason stopped at that
   * gate, so the ones after it on push never ran — and the world may have moved since (an author
   * demoted, a subject erased). The role gate reads the author's CURRENT role, so a demotion takes
   * effect at once, as auth.ts promises.
   *
   * They run in dependency order, not in the push loop's order: the intrinsic checks depend on
   * nothing, the author gate on the author existing, and the role gate on the author's User entity
   * being readable. See {@link replayRoleReason} for why inverting the last two corrupts a retryable
   * state into a terminal one.
   */
  if (!isSyncableEntityKind(change.entityType)) return repark('not_replicated')

  const invariant = payloadInvariantViolation(change)
  if (invariant) {
    logInvalidPayload(change, invariant)
    return repark('invalid_payload')
  }

  // Re-read current module flags: `module_disabled` is retryable precisely so enabling a module
  // lets a parked change through on requeue.
  const moduleFlags = await loadSiteModuleFlags(client, siteId)
  const moduleReason = moduleDisabledReason(change.entityType, moduleFlags)
  if (moduleReason) return repark(moduleReason)

  // On push both of these come after `module_disabled`, so a change parked for that reason never
  // met them; and a subject may have been erased while any parked change waited.
  const hlcReason = implausibleHlcReason(change, Date.now())
  if (hlcReason) return repark(hlcReason)
  const erased = erasureReason(
    change,
    await loadErasedKeys(client, siteId, [{ entityType: change.entityType, entityId: change.entityId }]),
    await loadErasedSubjects(client, siteId),
  )
  if (erased) return repark(erased)

  // `applyChange` knows nothing about authors, so the push path's author gate must be re-run here
  // against current state — otherwise a replay would wave through a change push would refuse.
  const knownAuthors = await preloadKnownAuthors(client, siteId, [change.authorId])
  const authorReason = authorReviewReason(change, knownAuthors)
  if (authorReason) return repark(authorReason)

  const entities = await loadEntitiesBatch(
    client,
    siteId,
    [{ entityType: change.entityType, entityId: change.entityId }],
    keyring,
  )
  const existing = entities.get(`${change.entityType}:${change.entityId}`) ?? null

  const roleReason = await replayRoleReason(client, siteId, change, keyring, existing)
  if (roleReason) return repark(roleReason)

  // Same Patient enc/projection scrub as the push loop — author's current role, not the operator's.
  const authorRole = await authorCurrentRole(client, siteId, change.authorId)
  const authorOverrides = await loadUserOverrides(client, siteId, change.authorId, keyring)
  const applied = applyChange({
    existing,
    change: patientChangeForRole(authorRole, change, authorOverrides),
  })

  if (applied.outcome === 'review') {
    // The reason can genuinely change once the base exists (an `update_without_base` on clinical
    // data becomes `clinical_inplace_update`). `created_at` stays put: it is when the change was
    // parked, and moving it would show the operator a conflict that looks brand new.
    await client.query('UPDATE sync_review SET reason = $1 WHERE change_id = $2', [
      applied.reason,
      changeId,
    ])
    await client.query('UPDATE sync_received SET outcome = $1 WHERE change_id = $2', [
      'review',
      changeId,
    ])
    return {
      status: 'done',
      result: { outcome: 'review', reason: applied.reason, serverTime: new Date().toISOString() },
    }
  }

  if (applied.outcome === 'applied') {
    // Same re-stamp as the push path: a replayed change that applies without moving the
    // watermark must still become visible to every peer's pull cursor.
    const serverHlc = new ServerHlcClock(client, siteId)
    const next = await advanceWatermarkIfStalled(serverHlc, existing, applied.next, Date.now())
    await saveEntity(client, siteId, change.entityType, change.entityId, next, keyring)
    await serverHlc.persist()
  }

  // Applied or skipped (superseded by a newer write): either way it no longer needs a human.
  const settled: ApplyOutcome = applied.outcome === 'applied' ? 'applied' : 'skipped'
  await client.query('UPDATE sync_received SET outcome = $1 WHERE change_id = $2', [settled, changeId])
  await client.query('DELETE FROM sync_review WHERE change_id = $1 AND site_id = $2', [changeId, siteId])

  return {
    status: 'done',
    result: { outcome: settled, serverTime: new Date().toISOString() },
  }
}
