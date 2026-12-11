import type pg from 'pg'
import {
  isAdoptableWireHlc,
  isUuidV4,
  moduleContextFromConfig,
  resolveModuleFlags,
  type ModuleId,
  type PayloadViolation,
  type ReviewReason,
  type WireChange,
} from '@kenelafia/api-contract'
import { log } from '../../runtime/observability.js'
import { subjectIdOf } from '../../sites/entityPurge.js'

/**
 * Report a refused payload to the operator's log.
 *
 * ONLY the field PATH and the stable code — never the value that failed. That is the same rule
 * `validation.ts` states for its own rejections, and it is not stylistic: `patch` holds patient data,
 * and a log line is the one artefact that leaves the database and lands in a shipper. `lines[2].dosage`
 * says exactly where to look without saying what was written there.
 *
 * Logged rather than left silent because a parked change is a signal that a workstation is bypassed
 * or buggy, and `sync_review` alone is a table nobody watches at 2 a.m.
 */
export function logInvalidPayload(change: WireChange, violation: PayloadViolation): void {
  log('warn', 'sync.invalid_payload', {
    change_id: change.changeId,
    entity_type: change.entityType,
    op: change.op,
    invariant_field: violation.field,
    invariant_code: violation.code,
  })
}

/** A device's very first `User` create vouches for itself — nothing else could have vouched first. */
function isUserBootstrap(change: WireChange): boolean {
  return change.entityType === 'User' && change.op === 'create' && change.entityId === change.authorId
}

/**
 * Author preconditions checked BEFORE `applyChange` — which knows nothing about authors.
 *
 * Shared by the push path and the replay path ({@link requeueReviewedChange}) so that replaying a
 * parked change can never sidestep a check the push path enforces. Takes the known-author set
 * rather than querying, so the push path can preload it once for a whole batch.
 *
 * Returns the reason to park the change under, or null when the author is acceptable.
 */
export function authorReviewReason(
  change: WireChange,
  knownAuthors: ReadonlySet<string>,
): ReviewReason | null {
  if (!isUuidV4(change.authorId)) return 'invalid_author'
  if (!isUserBootstrap(change) && !knownAuthors.has(change.authorId)) return 'unknown_author'
  return null
}

/**
 * Every serialized HLC a change would write into ordering-authoritative storage: the change's own
 * `hlc`, the patch's entity-level `updatedAtHlc` (which overrides `hlc` in `applyChange`), and every
 * per-field `fieldMeta.*.hlc` (which drives field-wise LWW in `mergePayloadFieldAware`). All are
 * client-chosen and all are compared lexicographically downstream, so a poisoned one anywhere in
 * this set can win a race forever.
 */
function incomingHlcs(change: WireChange): string[] {
  const out = [change.hlc]
  const patch = change.patch
  if (typeof patch.updatedAtHlc === 'string') out.push(patch.updatedAtHlc)
  const fieldMeta = patch.fieldMeta
  if (fieldMeta && typeof fieldMeta === 'object') {
    for (const meta of Object.values(fieldMeta as Record<string, unknown>)) {
      if (meta && typeof meta === 'object') {
        const h = (meta as { hlc?: unknown }).hlc
        if (typeof h === 'string') out.push(h)
      }
    }
  }
  return out
}

/**
 * Would applying this change adopt an HLC the server refuses to trust? Parks (does not 400) a change
 * carrying a malformed or implausibly-future stamp — see {@link isAdoptableWireHlc}. Server clock,
 * not the client's: the client is exactly the party whose clock we cannot trust here.
 */
export function implausibleHlcReason(change: WireChange, nowMillis: number): ReviewReason | null {
  return incomingHlcs(change).every((h) => isAdoptableWireHlc(h, nowMillis)) ? null : 'implausible_hlc'
}

/**
 * A record erased at the subject's request never comes back — neither under its own id (a
 * workstation offline during the erasure pushing its old edit) nor as a new record whose clear
 * `patientId` names an erased patient. Without this the resurrected row would also escape every
 * later purge: the retention sweep visits only rows whose `purged_at` is NULL. Terminal.
 */
export function erasureReason(
  change: WireChange,
  erasedKeys: ReadonlySet<string>,
  erasedSubjects: ReadonlySet<string>,
): ReviewReason | null {
  if (erasedKeys.has(`${change.entityType}:${change.entityId}`)) return 'subject_erased'
  const subject = subjectIdOf(change.entityType, change.entityId, change.patch ?? {})
  return subject && erasedSubjects.has(subject) ? 'subject_erased' : null
}

/**
 * Effective module flags for the site. A config without `moduleEntitlements: 'explicit'`
 * keeps the historical consultation practice. Fail-closed on a malformed explicit map:
 * unknown keys are dropped, and a clinical flag without the dossier does not turn the module on.
 */
export async function loadSiteModuleFlags(
  client: pg.PoolClient,
  siteId: string,
): Promise<Record<ModuleId, boolean>> {
  const { rows } = await client.query<{ config: unknown }>('SELECT config FROM sites WHERE id = $1', [
    siteId,
  ])
  return resolveModuleFlags(moduleContextFromConfig(rows[0]?.config))
}
