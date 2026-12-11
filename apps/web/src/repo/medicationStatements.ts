import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type {
  MedicationStatement,
  MedicationStatementSource,
  MedicationStatementStatus,
} from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { medicationMatchKey } from '@kenelafia/domain/medicationReconciliation'
import { nowIso } from '@/core/clock'
import { mergedAliasIds } from './patients'

/**
 * External treatments (`MedicationStatement`): what the patient takes that no prescription of this
 * facility covers — bought without one, a traditional remedy, another prescriber's. Recorded and
 * closed under `clinical:write`, read under `clinical:read`. Never dispensed, billed or sealed.
 */

export interface RecordMedicationStatementInput {
  patientId: string
  source: MedicationStatementSource
  label: string
  /** Catalogue code, when the medicine was picked from the catalogue. */
  code?: string
  dci?: string
  dosage?: string
  sourceDetail?: string
  encounterId?: string
}

export class MedicationStatementLabelRequiredError extends Error {
  readonly code = 'MEDICATION_STATEMENT_LABEL_REQUIRED'
  constructor() {
    super('An external treatment needs a name.')
    this.name = 'MedicationStatementLabelRequiredError'
  }
}

export class MedicationStatementAlreadyActiveError extends Error {
  readonly code = 'MEDICATION_STATEMENT_ALREADY_ACTIVE'
  constructor() {
    super('This external treatment is already recorded as taken.')
    this.name = 'MedicationStatementAlreadyActiveError'
  }
}

function trimmed(value: string | undefined): string | undefined {
  const t = value?.trim()
  return t ? t : undefined
}

/**
 * Records a medicine the patient takes now. One already listed as taken (same catalogue code, INN
 * or name) is refused: the line to correct is the one that is there.
 */
export async function recordMedicationStatement(
  db: KenelafiaDB,
  repos: Repositories,
  input: RecordMedicationStatementInput,
  ctx: WriteContext,
): Promise<MedicationStatement> {
  assertPermissionForContext(ctx, 'clinical:write')
  const label = trimmed(input.label)
  if (!label) throw new MedicationStatementLabelRequiredError()
  const fields = { label, code: trimmed(input.code), dci: trimmed(input.dci) }
  const key = medicationMatchKey(fields)
  const active = await listActivePatientMedicationStatements(db, repos, input.patientId)
  if (active.some((s) => medicationMatchKey(s) === key)) {
    throw new MedicationStatementAlreadyActiveError()
  }
  return repos.medicationStatements.create(
    {
      patientId: input.patientId,
      status: 'active',
      recordedAt: nowIso(),
      source: input.source,
      ...fields,
      dosage: trimmed(input.dosage),
      sourceDetail: trimmed(input.sourceDetail),
      recordedBy: ctx.userId,
      encounterId: input.encounterId,
    },
    ctx,
  )
}

/**
 * Takes a treatment off the active list: `stopped` when the patient no longer takes it,
 * `entered-in-error` when it should never have been recorded. The row stays, with who closed it.
 * One already closed is returned as it is.
 */
export async function closeMedicationStatement(
  _db: KenelafiaDB,
  repos: Repositories,
  id: string,
  status: Exclude<MedicationStatementStatus, 'active'>,
  ctx: WriteContext,
): Promise<MedicationStatement | undefined> {
  assertPermissionForContext(ctx, 'clinical:write')
  const current = await repos.medicationStatements.get(id)
  if (!current || current.status !== 'active') return current
  return repos.medicationStatements.update(id, { status, closedAt: nowIso(), closedBy: ctx.userId }, ctx)
}

/**
 * Every external treatment of a patient (merged records included), most recent first.
 *
 * Only `patientId`, `status` and `recordedAt` are cleartext: the name is sealed, so rows are
 * selected on the cleartext index and hydrated through the repository.
 */
export async function listPatientMedicationStatements(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<MedicationStatement[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.medicationStatements.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  const hydrated = (await repos.medicationStatements.hydrateRows(rows)).filter(
    (s): s is MedicationStatement => s != null,
  )
  return hydrated.sort((a, b) =>
    a.recordedAt < b.recordedAt ? 1 : a.recordedAt > b.recordedAt ? -1 : 0,
  )
}

/** The external treatments the patient takes now. */
export async function listActivePatientMedicationStatements(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<MedicationStatement[]> {
  return (await listPatientMedicationStatements(db, repos, patientId)).filter(
    (s) => s.status === 'active',
  )
}
