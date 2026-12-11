import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type {
  AllergyCategory,
  AllergyClinicalStatus,
  AllergyCriticality,
  AllergyIntolerance,
  AllergyReactionSeverity,
  AllergyVerificationStatus,
} from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { allergenLabel, getAllergen } from '@kenelafia/domain/reference/allergyCatalog'
import { nowIso } from '@/core/clock'
import { mergedAliasIds } from './patients'

/**
 * Structured allergies (AllergyIntolerance) — record, resolve, list active/patient history.
 * Guarded by `clinical:write` / `clinical:read`.
 *
 * ⛔ §7 STOP POINT. No medication–allergy cross-check is performed — catalog and alerts require
 * clinical validation before any real use.
 */

export interface RecordAllergyInput {
  patientId: string
  allergenCode: string
  /** Required when `allergenCode === 'AUTRE'`. */
  customLabel?: string
  category?: AllergyCategory
  verificationStatus?: AllergyVerificationStatus
  criticality?: AllergyCriticality
  reaction?: string
  reactionSeverity?: AllergyReactionSeverity
  onsetDate?: string
  notes?: string
  encounterId?: string
  recordedAt?: string
}

export class UnknownAllergenError extends Error {
  readonly code = 'UNKNOWN_ALLERGEN'
  constructor(code: string) {
    super(`Unknown allergen code: ${code}`)
    this.name = 'UnknownAllergenError'
  }
}

export class AllergenLabelRequiredError extends Error {
  readonly code = 'ALLERGEN_LABEL_REQUIRED'
  constructor() {
    super('A custom label is required when the allergen is "Other".')
    this.name = 'AllergenLabelRequiredError'
  }
}

export class AllergyAlreadyActiveError extends Error {
  readonly code = 'ALLERGY_ALREADY_ACTIVE'
  constructor() {
    super('This allergen is already recorded as active for the patient.')
    this.name = 'AllergyAlreadyActiveError'
  }
}

/** A free-text allergen names the same substance when its words do, whatever the case or spaces. */
function sameAllergen(a: Pick<AllergyIntolerance, 'allergenCode' | 'allergenLabel'>, b: typeof a) {
  if (a.allergenCode !== b.allergenCode) return false
  if (a.allergenCode !== 'AUTRE') return true
  const words = (label: string) => label.trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr')
  return words(a.allergenLabel) === words(b.allergenLabel)
}

function resolveAllergenFields(
  input: RecordAllergyInput,
): Pick<AllergyIntolerance, 'allergenCode' | 'allergenLabel' | 'category'> {
  const def = getAllergen(input.allergenCode)
  if (!def && input.allergenCode !== 'AUTRE') throw new UnknownAllergenError(input.allergenCode)
  if (input.allergenCode === 'AUTRE' && !input.customLabel?.trim()) {
    throw new AllergenLabelRequiredError()
  }
  const category = input.category ?? def?.category ?? 'other'
  return {
    allergenCode: input.allergenCode,
    allergenLabel: allergenLabel(input.allergenCode, input.customLabel),
    category,
  }
}

/**
 * Records a new active allergy for the patient. An allergen already active in the record is
 * refused: a second line of the same allergy is noise in the banner, and the one to update is the
 * line that is there. A resolved one can be recorded again — the allergy came back.
 */
export async function recordAllergy(
  db: KenelafiaDB,
  repos: Repositories,
  input: RecordAllergyInput,
  ctx: WriteContext,
): Promise<AllergyIntolerance> {
  assertPermissionForContext(ctx, 'clinical:write')
  const allergen = resolveAllergenFields(input)
  const active = await listActivePatientAllergies(db, repos, input.patientId)
  if (active.some((a) => sameAllergen(a, allergen))) throw new AllergyAlreadyActiveError()
  return repos.allergies.create(
    {
      patientId: input.patientId,
      encounterId: input.encounterId,
      ...allergen,
      clinicalStatus: 'active',
      verificationStatus: input.verificationStatus ?? 'confirmed',
      criticality: input.criticality,
      reaction: input.reaction?.trim() ? input.reaction.trim() : undefined,
      reactionSeverity: input.reactionSeverity,
      onsetDate: input.onsetDate,
      notes: input.notes?.trim() ? input.notes.trim() : undefined,
      recordedAt: input.recordedAt ?? nowIso(),
      recordedBy: ctx.userId,
    },
    ctx,
  )
}

/** Marks an allergy inactive/resolved (does not delete history). */
export async function resolveAllergy(
  _db: KenelafiaDB,
  repos: Repositories,
  allergyId: string,
  ctx: WriteContext,
  opts?: { status?: Extract<AllergyClinicalStatus, 'inactive' | 'resolved'>; reason?: string },
): Promise<AllergyIntolerance> {
  assertPermissionForContext(ctx, 'clinical:write')
  const status = opts?.status ?? 'resolved'
  return repos.allergies.update(
    allergyId,
    {
      clinicalStatus: status,
      resolvedAt: nowIso(),
      resolveReason: opts?.reason?.trim() ? opts.reason.trim() : undefined,
    },
    ctx,
  )
}

/** Active allergies for a patient (merged aliases), most recent first. */
export async function listActivePatientAllergies(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<AllergyIntolerance[]> {
  return (await listPatientAllergies(db, repos, patientId)).filter((a) => a.clinicalStatus === 'active')
}

/**
 * Full allergy history for a patient (merged aliases), most recent first.
 *
 * Only `patientId`, `clinicalStatus` and `recordedAt` survive cleartext (`sealOptions.ts`);
 * `allergenLabel`, `category` and `reaction` are sealed. The repository has no per-patient index,
 * so this selects on the cleartext index then hydrates each row through the repository to
 * decrypt — a raw Dexie read would carry no allergen name.
 */
export async function listPatientAllergies(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<AllergyIntolerance[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.allergies.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  const hydrated = (await repos.allergies.hydrateRows(rows)).filter(
    (a): a is AllergyIntolerance => a != null,
  )
  return hydrated.sort((a, b) =>
    a.recordedAt < b.recordedAt ? 1 : a.recordedAt > b.recordedAt ? -1 : 0,
  )
}

/** Count of active structured allergies — for header flags. */
export async function countActivePatientAllergies(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<number> {
  return (await listActivePatientAllergies(db, repos, patientId)).length
}
