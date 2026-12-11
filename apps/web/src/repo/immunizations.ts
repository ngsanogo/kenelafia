import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { Immunization, MedicationRoute } from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { nowIso } from '@/core/clock'
import { findVaccine } from '@kenelafia/domain/reference/vaccineCatalog'
import { mergedAliasIds } from './patients'

/**
 * Administered vaccine doses (`Immunization`).
 *
 * Same shape as `repo/procedures.ts`: RBAC-guarded writes delegated to the sealed repository, list
 * functions reading the cleartext index then re-hydrating, because the vaccine code, the lot and
 * every clinical detail live inside the encrypted envelope.
 */

export class UnknownVaccineCodeError extends Error {
  readonly code = 'UNKNOWN_VACCINE_CODE'
  constructor(readonly vaccineCode: string) {
    super(`Unknown vaccine code: ${vaccineCode}`)
    this.name = 'UnknownVaccineCodeError'
  }
}

export interface RecordImmunizationInput {
  patientId: string
  /** Catalogue code — resolved here so `label` is frozen onto the record. */
  vaccineCode: string
  doseNumber?: number
  lotNumber?: string
  expiryDate?: string
  site?: string
  route?: MedicationRoute
  encounterId?: string
  performerId?: string
  notes?: string
  /** Defaults to now. Pass an explicit instant when transcribing a paper booklet. */
  administeredAt?: string
}

function frozenLabel(vaccineCode: string): string {
  const entry = findVaccine(vaccineCode)
  if (!entry) throw new UnknownVaccineCodeError(vaccineCode)
  return entry.label
}

/**
 * Records an administered dose. Needs `clinical:write`.
 *
 * `route` defaults to the catalogue's route for that vaccine — BCG is intradermal whether or not
 * anyone types it — but an explicitly passed route always wins: the site knows what it did.
 */
export async function recordImmunization(
  _db: KenelafiaDB,
  repos: Repositories,
  input: RecordImmunizationInput,
  ctx: WriteContext,
): Promise<Immunization> {
  assertPermissionForContext(ctx, 'clinical:write')
  const label = frozenLabel(input.vaccineCode)
  return repos.immunizations.create(
    {
      patientId: input.patientId,
      status: 'completed',
      administeredAt: input.administeredAt ?? nowIso(),
      vaccineCode: input.vaccineCode,
      label,
      doseNumber: input.doseNumber,
      lotNumber: input.lotNumber,
      expiryDate: input.expiryDate,
      site: input.site,
      route: input.route ?? findVaccine(input.vaccineCode)?.route,
      encounterId: input.encounterId,
      performerId: input.performerId ?? ctx.userId,
      notes: input.notes,
    },
    ctx,
  )
}

export interface NotGivenInput {
  patientId: string
  vaccineCode: string
  doseNumber?: number
  /** Why — contraindication, refusal, stock-out. Required: an undocumented non-dose is noise. */
  reason: string
  encounterId?: string
  at?: string
}

/**
 * Records that a scheduled dose was not given, with its reason.
 *
 * Distinct from simply leaving it absent: a refusal or a stock-out is a fact the next session needs,
 * and it stops the dose being re-listed as due every single day, which is what buries the doses that
 * genuinely still need giving.
 */
export async function recordImmunizationNotGiven(
  _db: KenelafiaDB,
  repos: Repositories,
  input: NotGivenInput,
  ctx: WriteContext,
): Promise<Immunization> {
  assertPermissionForContext(ctx, 'clinical:write')
  const label = frozenLabel(input.vaccineCode)
  return repos.immunizations.create(
    {
      patientId: input.patientId,
      status: 'not-done',
      administeredAt: input.at ?? nowIso(),
      vaccineCode: input.vaccineCode,
      label,
      doseNumber: input.doseNumber,
      encounterId: input.encounterId,
      notGivenReason: input.reason,
      performerId: ctx.userId,
    },
    ctx,
  )
}

/** Flags a dose as entered in error — it stops counting, without vanishing from the audit trail. */
export async function markImmunizationEnteredInError(
  _db: KenelafiaDB,
  repos: Repositories,
  immunizationId: string,
  ctx: WriteContext,
): Promise<Immunization> {
  assertPermissionForContext(ctx, 'clinical:write')
  return repos.immunizations.update(immunizationId, { status: 'entered-in-error' }, ctx)
}

async function hydrateAll(repos: Repositories, rows: readonly Immunization[]): Promise<Immunization[]> {
  return repos.immunizations.hydrateRows(rows)
}

/** Immunisation history for a patient (merged aliases included), most recent first. */
export async function listPatientImmunizations(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Immunization[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.immunizations.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  return (await hydrateAll(repos, rows)).sort((a, b) =>
    a.administeredAt < b.administeredAt ? 1 : a.administeredAt > b.administeredAt ? -1 : 0,
  )
}
