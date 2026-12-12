import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { Patch, WriteContext } from './repository'
import type { Patient } from '@kenelafia/domain/entities'
import { PatientMergeError } from '@kenelafia/domain/errors'
import { evaluateMotherLink } from '@kenelafia/domain/motherLink'
import { assertPermissionForContext } from '@kenelafia/api-contract'
// `logAccess`, not `logAccessBestEffort`: a merge is the one operation whose trace conditions the
// act itself, unlike a failed login or opening a record where blocking care would be worse.
import { logAccess, type AccessActor } from './accessLog'
import { dedupeIdentifiers, identifierKey } from '@/core/identifier'
import { foldText } from '@/forms/codedSearch'

/**
 * Patient merge and survivor resolution.
 *
 * Search / fuzzy dedup live in {@link ./patientIndex}. The tombstone touches clear keys only
 * (`mergedInto`, `readableId`, UUID); carrying what the duplicate's form alone held onto the
 * survivor (`carryFormIntoSurvivor`) needs the session key.
 *
 * Rules:
 * - Non-destructive: secondary gets `mergedInto` then a soft-delete tombstone; UUIDs survive.
 * - Nothing the survivor's form says is overwritten. The secondary's identifiers, its free-text
 *   allergies, history and directives, and its blood group are added where the survivor lacks them:
 *   every screen reads them on the surviving form alone.
 * - Whoever merges must be able to read the record: a workstation that does not receive those texts
 *   could not carry them, and would not know it.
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
  assertPermissionForContext(ctx, 'clinical:read')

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

  await carryFormIntoSurvivor(repos, survivorId, secondaryId, ctx)

  // Atomic: link + tombstone in ONE write (no window where mergedInto is set but still active).
  // The merge's last write: a cut before it leaves the duplicate on screen, to be merged again.
  return repos.patients.softDeleteWithClearPatch(
    secondaryId,
    `Fusion vers ${survivor.readableId}`,
    { mergedInto: survivorId },
    ctx,
  )
}

/** What the identity form holds as free text, and nothing else does. */
const FORM_TEXTS = [
  'allergiesSummary',
  'medicalHistorySummary',
  'advanceDirectivesSummary',
  'adminNotes',
] as const satisfies readonly (keyof Patient)[]

/**
 * What the form answers once. Those on one line make sense together only: half an address or half a
 * blood group from each record would make one that nobody gave. `motherId` follows its own rule.
 */
const FORM_ANSWERS = [
  ['gender'],
  ['bloodGroup', 'rhesus'],
  ['phone'],
  ['email'],
  ['address', 'village', 'commune', 'city', 'region'],
  ['nationality'],
  ['maritalStatus'],
  ['occupation'],
  ['emergencyContactName', 'emergencyContactPhone'],
  ['trustedPersonName', 'trustedPersonPhone'],
  ['coverage'],
  ['householdId', 'householdHead', 'housing'],
] as const satisfies readonly (readonly (keyof Patient)[])[]

const TEXT_SEPARATOR = ' ; '

/**
 * The survivor's text followed by the duplicate's, or `undefined` when that adds nothing. Two texts
 * that are merely close are both kept: saying an allergy twice costs less than losing one.
 */
function joinedText(own: string | undefined, absorbed: string | undefined): string | undefined {
  const kept = own?.trim() ?? ''
  const added = absorbed?.trim() ?? ''
  if (!added || foldText(added) === foldText(kept)) return undefined
  // Already carried by a merge that was cut before its last write.
  if (kept.endsWith(`${TEXT_SEPARATOR}${added}`)) return undefined
  return kept ? `${kept}${TEXT_SEPARATOR}${added}` : added
}

/** Whether a form answers: an empty field, « unknown » and an unticked box say nothing. */
const answered = (value: unknown): boolean =>
  typeof value === 'string'
    ? value.trim() !== '' && value !== 'unknown'
    : value !== undefined && value !== null && value !== false

const sameAnswer = (a: unknown, b: unknown): boolean =>
  typeof a === 'string' && typeof b === 'string' ? foldText(a) === foldText(b) : a === b

/** Whether the duplicate may complete these answers: nothing said yet, or what both say agrees. */
function completes(survivor: Patient, duplicate: Patient, fields: readonly (keyof Patient)[]): boolean {
  const said = fields.filter((field) => answered(survivor[field]))
  const common = said.filter((field) => answered(duplicate[field]))
  return (
    said.length === 0 ||
    (common.length > 0 && common.every((field) => sameAnswer(survivor[field], duplicate[field])))
  )
}

/**
 * What the duplicate's form says and the survivor's does not. Where both answer, the survivor's
 * stands: two records that disagree are for a person to settle, before the merge.
 */
function absorbedAnswers(survivor: Patient, duplicate: Patient): Patch<Patient, never> {
  const patch: Patch<Patient, never> = {}
  for (const field of FORM_TEXTS) {
    const text = joinedText(survivor[field], duplicate[field])
    if (text) patch[field] = text
  }
  for (const fields of FORM_ANSWERS) {
    if (!completes(survivor, duplicate, fields)) continue
    for (const field of fields) {
      if (!answered(survivor[field]) && answered(duplicate[field])) {
        Object.assign(patch, { [field]: duplicate[field] })
      }
    }
  }
  return patch
}

/**
 * The mother linked to the duplicate, where the survivor has none and may have her: the same rule as
 * linking her by hand. A link the survivor's own birth date rules out is left behind, never an
 * obstacle to the merge.
 */
async function absorbedMother(
  repos: Repositories,
  survivor: Patient,
  duplicate: Patient,
): Promise<string | undefined> {
  if (answered(survivor.motherId) || !duplicate.motherId) return undefined
  const mother = await resolveMerged(repos, duplicate.motherId)
  return evaluateMotherLink(survivor, mother).ok ? mother?.id : undefined
}

/**
 * Carries onto the survivor what only the absorbed duplicate's form held: no screen opens that form
 * again, so an allergy, a phone number or a mother left there is lost. Union, never overwrite:
 * the survivor keeps what it says, the duplicate only adds what it lacked; no gain means no write.
 * The fields are sealed, so (unlike the tombstone) this step needs the session key. Runs before the
 * tombstone: a merge cut after the tombstone could not be done again from the screens, and nothing
 * would ever be carried over. Safe to repeat.
 */
async function carryFormIntoSurvivor(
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
  const patch = absorbedAnswers(survivor, secondary)
  const motherId = await absorbedMother(repos, survivor, secondary)
  if (motherId) patch.motherId = motherId
  if (gained.length > 0) {
    patch.identifiers = dedupeIdentifiers([...(survivor.identifiers ?? []), ...gained])
  }
  if (Object.keys(patch).length === 0) return
  await repos.patients.update(survivorId, patch, ctx)
}

/**
 * The record a row belongs to now: the one it names, or the one that absorbed it. Undefined when
 * that record is deleted or unknown.
 *
 * A row is never moved by a merge, so whatever starts from a row (a visit on the agenda, a
 * prescription to hand over) reads its patient here. `patients.get` answers nothing for a merged
 * record: the line would lose its name, and the act it offers could not start.
 */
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
    return current.deletedAt == null ? current : undefined
  }
  return undefined
}

/** {@link resolveMerged}, id only: reads no sealed field. The id itself when nothing absorbed it. */
export async function survivorIdOf(db: KenelafiaDB, id: string): Promise<string> {
  const seen = new Set<string>()
  let currentId = id
  while (!seen.has(currentId)) {
    seen.add(currentId)
    const into = (await db.patients.get(currentId))?.mergedInto
    if (!into) return currentId
    currentId = into
  }
  return id
}

/**
 * {@link survivorIdOf} for many rows at once: who each of them is about. Whatever counts people, or
 * applies to a row what one of them decided, groups by this and never by the id the row carries.
 * Reads the merged records alone, through their index, and no sealed field.
 */
export async function survivorLookup(db: KenelafiaDB): Promise<(patientId: string) => string> {
  const mergedInto = new Map<string, string>()
  await db.patients
    .where('mergedInto')
    .above('')
    .each((row) => {
      if (row.mergedInto) mergedInto.set(row.id, row.mergedInto)
    })
  return (patientId) => {
    const seen = new Set<string>()
    let id = patientId
    for (let into = mergedInto.get(id); into !== undefined; into = mergedInto.get(id)) {
      if (seen.has(id)) return patientId
      seen.add(id)
      id = into
    }
    return id
  }
}

/** These records' ids, and those of every record they absorbed: what holds for a person holds for both. */
export async function withAbsorbedIds(
  db: KenelafiaDB,
  ids: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const survivorOf = await survivorLookup(db)
  const absorbed = await db.patients.where('mergedInto').above('').primaryKeys()
  return new Set([...ids, ...absorbed.filter((id) => ids.has(survivorOf(id)))])
}

/**
 * Every id one person's rows may carry: the surviving record and all it absorbed, whichever of them
 * is asked for. Clinical rows stay under the loser's `patientId` (append-only), so reads must scan
 * this alias set or the absorbed history disappears; asked with the loser's id, read off one of its
 * rows, half the allergies would be missing from a safety check. Bounded BFS, cycle-safe;
 * `mergedInto` is indexed, so each step is an index lookup, never a full scan.
 */
export async function mergedAliasIds(db: KenelafiaDB, patientId: string): Promise<string[]> {
  const survivorId = await survivorIdOf(db, patientId)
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
