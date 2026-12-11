import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { Patient } from '@kenelafia/domain/entities'
import { PatientMergeError } from '@kenelafia/domain/errors'
import { assertPermissionForContext } from '@kenelafia/api-contract'
// `logAccess`, not `logAccessBestEffort`: a merge is the one operation whose trace conditions the
// act itself, unlike a failed login or opening a record where blocking care would be worse.
import { logAccess, type AccessActor } from './accessLog'
import { dedupeIdentifiers, identifierKey } from '@/core/identifier'

/**
 * Patient merge and survivor resolution.
 *
 * Search / fuzzy dedup live in {@link ./patientIndex}. The tombstone touches clear keys only
 * (`mergedInto`, `readableId`, UUID); unioning the duplicate's sealed identifiers onto the survivor
 * (`unionIdentifiersIntoSurvivor`) needs the session key.
 *
 * Rules:
 * - Non-destructive: secondary gets `mergedInto` then a soft-delete tombstone; UUIDs survive.
 * - Identity fields of the survivor are never overwritten by the secondary, but its identifiers
 *   are unioned in (adding what the survivor lacked, never replacing).
 * - Primary id is resolved to the final survivor (merge-into-already-merged is safe).
 * - Secondary already merged into another survivor → refuse; into the same survivor → idempotent.
 * - Clinical rows stay under their original `patientId` (append-only); readers use the alias scan.
 * - Link and tombstone share one repository write (never "linked but still visible").
 * - The access-log entry is written before the write and is not optional: if it cannot be
 *   recorded, the merge does not happen (fail-closed).
 */

export interface MergePatientsAudit {
  /**
   * Richer actor than `ctx`, for the audit screen's caregiver name. Optional: `ctx` already covers
   * the trace itself, so omitting this degrades the label only, never fail-closed safety.
   */
  actor?: AccessActor
}

/**
 * Walk `mergedInto` on raw rows (including tombstones) until the living survivor.
 * Cycles abort with {@link PatientMergeError} (`cycle`).
 */
async function resolveSurvivorId(db: KenelafiaDB, id: string): Promise<string> {
  const seen = new Set<string>()
  let currentId = id
  while (!seen.has(currentId)) {
    seen.add(currentId)
    const row = await db.patients.get(currentId)
    if (!row) throw new PatientMergeError('primary-not-found', `Record not found: ${currentId}.`)
    if (row.mergedInto) {
      currentId = row.mergedInto
      continue
    }
    if (row.deletedAt != null) {
      throw new PatientMergeError(
        'primary-not-found',
        `Record ${currentId} is deleted and is not a merge survivor.`,
      )
    }
    return currentId
  }
  throw new PatientMergeError('cycle', `Cyclic merge chain detected starting from ${id}.`)
}

/**
 * Non-destructive merge of two patient records. The secondary is linked to the (resolved)
 * survivor then soft-deleted — never hard-deleted. Clinical history stays under the secondary
 * UUID; {@link mergedAliasIds} makes it visible from the survivor.
 */
export async function mergePatients(
  db: KenelafiaDB,
  repos: Repositories,
  primaryId: string,
  secondaryId: string,
  ctx: WriteContext,
  audit?: MergePatientsAudit,
): Promise<Patient> {
  assertPermissionForContext(ctx, 'patient:merge')

  if (primaryId === secondaryId) {
    throw new PatientMergeError('self', 'Cannot merge a record with itself.')
  }

  const survivorId = await resolveSurvivorId(db, primaryId)
  if (survivorId === secondaryId) {
    throw new PatientMergeError('self', 'Cannot merge a record with itself.')
  }

  const secondary = await db.patients.get(secondaryId)
  if (!secondary) {
    throw new PatientMergeError('secondary-not-found', `Secondary record not found: ${secondaryId}.`)
  }

  if (secondary.mergedInto) {
    const secondarySurvivor = await resolveSurvivorId(db, secondaryId)
    if (secondarySurvivor === survivorId) {
      // Idempotent: already absorbed into this survivor.
      const existing = await repos.patients.getIncludingDeleted(secondaryId)
      if (!existing) {
        throw new PatientMergeError('secondary-not-found', `Secondary record not found: ${secondaryId}.`)
      }
      return existing
    }
    throw new PatientMergeError(
      'secondary-already-merged',
      `This record is already merged into another survivor (${secondarySurvivor}).`,
    )
  }

  if (secondary.deletedAt != null) {
    throw new PatientMergeError(
      'secondary-deleted',
      `Secondary record ${secondaryId} is already soft-deleted (without merge).`,
    )
  }

  const survivor = await db.patients.get(survivorId)
  if (!survivor || survivor.deletedAt != null) {
    throw new PatientMergeError('primary-not-found', `Survivor record not found: ${survivorId}.`)
  }

  // Fail-closed: the audit trace conditions the merge. Written before the write, not retried, and
  // not optional, so no caller can merge two patient records without leaving a trace. Placed after
  // all validation, so only a write failure can still stop it — a disk incident blocking the merge
  // is preferable to a patient merge with no trace.
  await logAccess(
    db,
    {
      actor: audit?.actor ?? ctx,
      action: 'merge',
      targetType: 'Patient',
      targetId: survivorId,
      targetLabel: `${survivor.readableId} ← ${secondary.readableId}`,
      reason: `secondary=${secondaryId}`,
    },
    repos.keyProvider,
  )

  await unionIdentifiersIntoSurvivor(repos, survivorId, secondaryId, ctx)

  // Atomic: link + tombstone in ONE write (no window where mergedInto is set but still active).
  // The merge's last write: a cut before it leaves the duplicate on screen, to be merged again.
  return repos.patients.softDeleteWithClearPatch(
    secondaryId,
    `Fusion vers ${survivor.readableId}`,
    { mergedInto: survivorId },
    ctx,
  )
}

/**
 * Carries the absorbed duplicate's identifiers onto the survivor, so a number recorded only on the
 * duplicate stays findable under the survivor. Union, never overwrite: the survivor keeps its own
 * spellings, the duplicate only adds what it lacked, deduped by the tolerant key; no gain means no
 * write. Identifiers are sealed, so (unlike the tombstone) this step needs the session key. Runs
 * before the tombstone: a merge cut after the tombstone could not be done again from the screens,
 * and the identifiers would never be carried over. Safe to repeat.
 */
async function unionIdentifiersIntoSurvivor(
  repos: Repositories,
  survivorId: string,
  secondaryId: string,
  ctx: WriteContext,
): Promise<void> {
  const [survivor, secondary] = await Promise.all([
    repos.patients.get(survivorId),
    repos.patients.getIncludingDeleted(secondaryId),
  ])
  if (!survivor || !secondary) return
  const survivorKeys = new Set((survivor.identifiers ?? []).map(identifierKey))
  const gained = (secondary.identifiers ?? []).filter((id) => !survivorKeys.has(identifierKey(id)))
  if (gained.length === 0) return
  await repos.patients.update(
    survivorId,
    { identifiers: dedupeIdentifiers([...(survivor.identifiers ?? []), ...gained]) },
    ctx,
  )
}

/** Follow the merge chain to the living survivor (hydrated via the repository). */
export async function resolveMerged(repos: Repositories, id: string): Promise<Patient | undefined> {
  const seen = new Set<string>()
  let currentId = id
  while (!seen.has(currentId)) {
    seen.add(currentId)
    const current = await repos.patients.getIncludingDeleted(currentId)
    if (!current) return undefined
    if (current.mergedInto) {
      currentId = current.mergedInto
      continue
    }
    return (await repos.patients.get(currentId)) ?? undefined
  }
  return undefined
}

/**
 * Identity set that resolves to `survivorId`: the survivor itself plus every record whose
 * `mergedInto` chain ends there. Clinical rows stay under the loser's `patientId` (append-only), so
 * reads must scan this alias set or the absorbed history disappears. Bounded BFS, cycle-safe;
 * `mergedInto` is indexed, so each step is an index lookup, never a full scan.
 */
export async function mergedAliasIds(db: KenelafiaDB, survivorId: string): Promise<string[]> {
  const seen = new Set<string>([survivorId])
  let frontier: string[] = [survivorId]
  while (frontier.length) {
    const next: string[] = []
    for (const current of frontier) {
      for (const alias of await db.patients.where('mergedInto').equals(current).toArray()) {
        if (!seen.has(alias.id)) {
          seen.add(alias.id)
          next.push(alias.id)
        }
      }
    }
    frontier = next
  }
  return [...seen]
}
