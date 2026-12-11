import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type {
  Condition,
  ConditionClinicalStatus,
  ConditionVerificationStatus,
} from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { nowIso, todayLocalIso } from '@/core/clock'
import { EntityNotFoundError } from '@kenelafia/domain/errors'
import { answerLabel, diagnosisIcd10, getConcept } from '@/clinical/registry'
import { mergedAliasIds } from './patients'

/**
 * Curated problem list (`Condition`).
 *
 * Sits alongside the projection over diagnosis observations (`patientProblems.ts`), never replacing
 * it: the projection is free, needs no extra data entry, and answers "what was recorded". This adds
 * the clinician's assertion — active or resolved, since when, principal or comorbid.
 */

export class UnknownDiagnosisCodeError extends Error {
  readonly code = 'UNKNOWN_DIAGNOSIS_CODE'
  constructor(readonly diagnosisCode: string) {
    super(`Unknown diagnosis code: ${diagnosisCode}`)
    this.name = 'UnknownDiagnosisCodeError'
  }
}

export interface RecordConditionInput {
  patientId: string
  /** Concept the code belongs to (`diagnostic-general`…) — resolves the label and the ICD-10 candidate. */
  conceptCode: string
  /** Local answer code of the diagnosis. */
  code: string
  encounterId?: string
  onsetDate?: string
  isPrimary?: boolean
  verificationStatus?: ConditionVerificationStatus
  notes?: string
  recordedAt?: string
}

/**
 * Freezes label + ICD-10 candidate from the registry.
 *
 * Refuses a code the registry does not know, rather than storing a problem with an empty label: a
 * problem list nobody can read is worse than an empty one, and a silent typo would only surface
 * months later.
 */
function frozenFromRegistry(conceptCode: string, code: string): { label: string; icd10?: string } {
  const concept = getConcept(conceptCode)
  const answerSet = concept?.answerSet ?? ''
  const label = answerLabel(answerSet, code)
  // `answerLabel` echoes the code back when it resolves nothing — that echo is the failure signal.
  if (!concept || label === code) throw new UnknownDiagnosisCodeError(`${conceptCode}::${code}`)
  return { label, icd10: diagnosisIcd10(conceptCode, code) }
}

/** Adds a problem to the curated list (`active` by default). Needs `clinical:write`. */
export async function recordCondition(
  _db: KenelafiaDB,
  repos: Repositories,
  input: RecordConditionInput,
  ctx: WriteContext,
): Promise<Condition> {
  assertPermissionForContext(ctx, 'clinical:write')
  const { label, icd10 } = frozenFromRegistry(input.conceptCode, input.code)
  return repos.conditions.create(
    {
      patientId: input.patientId,
      clinicalStatus: 'active',
      recordedAt: input.recordedAt ?? nowIso(),
      encounterId: input.encounterId,
      code: input.code,
      conceptCode: input.conceptCode,
      label,
      icd10,
      onsetDate: input.onsetDate,
      isPrimary: input.isPrimary,
      verificationStatus: input.verificationStatus ?? 'confirmed',
      notes: input.notes,
    },
    ctx,
  )
}

/**
 * Marks a problem resolved, with the date it ended.
 *
 * `abatementDate` defaults to today rather than being left empty: "resolved, we do not know when"
 * is almost never the truth, and an empty date makes every duration computation silently skip the
 * row instead of counting it.
 */
export async function resolveCondition(
  _db: KenelafiaDB,
  repos: Repositories,
  conditionId: string,
  ctx: WriteContext,
  abatementDate?: string,
): Promise<Condition> {
  assertPermissionForContext(ctx, 'clinical:write')
  const existing = await repos.conditions.get(conditionId)
  if (!existing) throw new EntityNotFoundError('Condition', conditionId)
  return repos.conditions.update(
    conditionId,
    { clinicalStatus: 'resolved', abatementDate: abatementDate ?? todayLocalIso() },
    ctx,
  )
}

/**
 * Puts a resolved problem back on the active list.
 *
 * Clears `abatementDate` with `''`, never `undefined`: `stripProtected` drops undefined keys, so an
 * `undefined` here would silently leave a resolved-on date on an active problem (the one
 * `core/clearableField.ts` exists for). The clear is emitted only when there is something to
 * clear — re-asserting emptiness every call would bump the field's HLC for nothing and, under
 * field-level LWW, could clobber a concurrent station's real value.
 */
export async function reactivateCondition(
  _db: KenelafiaDB,
  repos: Repositories,
  conditionId: string,
  ctx: WriteContext,
  status: Extract<ConditionClinicalStatus, 'active' | 'recurrence'> = 'recurrence',
): Promise<Condition> {
  assertPermissionForContext(ctx, 'clinical:write')
  const existing = await repos.conditions.get(conditionId)
  if (!existing) throw new EntityNotFoundError('Condition', conditionId)
  const clearAbatement = existing.abatementDate != null && existing.abatementDate !== ''
  return repos.conditions.update(
    conditionId,
    { clinicalStatus: status, ...(clearAbatement ? { abatementDate: '' } : {}) },
    ctx,
  )
}

/** Flags a problem as entered in error — it stops counting without vanishing from the audit trail. */
export async function markConditionEnteredInError(
  _db: KenelafiaDB,
  repos: Repositories,
  conditionId: string,
  ctx: WriteContext,
): Promise<Condition> {
  assertPermissionForContext(ctx, 'clinical:write')
  return repos.conditions.update(
    conditionId,
    { verificationStatus: 'entered-in-error', clinicalStatus: 'inactive' },
    ctx,
  )
}

async function hydrateAll(repos: Repositories, rows: readonly Condition[]): Promise<Condition[]> {
  return repos.conditions.hydrateRows(rows)
}

/** Curated problems for a patient (merged aliases included), most recently recorded first. */
export async function listPatientConditions(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Condition[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.conditions.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  return (await hydrateAll(repos, rows)).sort((a, b) =>
    a.recordedAt < b.recordedAt ? 1 : a.recordedAt > b.recordedAt ? -1 : 0,
  )
}

/** Is this problem currently a live concern? Excludes anything entered in error. */
export function isActiveCondition(c: Condition): boolean {
  if (c.verificationStatus === 'entered-in-error' || c.verificationStatus === 'refuted') return false
  return c.clinicalStatus === 'active' || c.clinicalStatus === 'recurrence'
}
