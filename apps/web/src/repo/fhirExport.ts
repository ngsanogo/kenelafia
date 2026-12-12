import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import { assertPermissionForContext, canWithOverrides, type PersonRights } from '@kenelafia/api-contract'
import { logAccess, type AccessActor } from './accessLog'
import { buildPatientBundle, type FhirBundle } from '@/fhir/resources'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'
import { codedDiagnoses } from './researchData'
import { listPatientAllergies } from './allergies'
import { resolveMother } from './patientFamily'
import { mergedAliasIds } from './patients'
import type { FormResponse, Patient, StockMovement } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { isSensitiveEncounter } from '@kenelafia/domain/sensitiveEncounter'
import { listPatientConsents } from './consent'
import { withoutSuperseded } from './clinical'
import { requireExportReason } from '@/repo/exportReason'

/**
 * Assembles a patient's care record (pregnancies, visits, observations) and projects it into an
 * FHIR R4 Bundle via pure builders in `fhir/resources` (no FHIR resource is stored; the internal
 * model stays the source of truth).
 *
 * This is identifying care-record data, not the pseudonymized research export
 * (`researchExport.ts`): it requires the `data:export` permission before any read and is audited
 * via `logAccess`.
 *
 * A record that absorbed duplicates leaves whole, as the chart shows it: a merge never moves a row,
 * so every read scans the merged set (`mergedAliasIds`) and each resource is handed over under the
 * surviving patient, which keeps the bundle self-consistent.
 *
 * A visit marked sensitive, and what was noted during one, leaves only with someone who may open it
 * (`clinical:read:sensitive`, exceptions included), as on the server's read API. The dialog says so.
 */

export interface FhirExportContext extends PersonRights {
  actor: AccessActor
  /** Mandatory justification — audited with the export. */
  reason: string
}

export interface PatientFhirExport {
  patient: Patient
  bundle: FhirBundle
  /** Included observation count — UI confirmation indicator. */
  observationCount: number
  /** Included signed reports (DocumentReference) count — UI indicator. */
  reportCount: number
  /** Included attachments (metadata DocumentReference) count — UI indicator. */
  documentCount: number
  /** Included filled forms (QuestionnaireResponse) count — UI indicator. */
  formResponseCount: number
  /**
   * Count of ICD-10 diagnosis codes withheld pending clinical validation. `0` when disclosed or
   * when the record had none, so the UI warns only when something was actually withheld.
   */
  diagnosisCodesWithheld: number
}

export async function exportPatientFhir(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  ctx: FhirExportContext,
): Promise<PatientFhirExport> {
  // Unauthorized role gets no data: check before any read (fail-fast).
  assertPermissionForContext(ctx, 'data:export')
  // An identifying export without a traced motive is refused, before any read.
  const justification = requireExportReason(ctx.reason)

  const patient = await repos.patients.get(patientId)
  if (!patient) throw new Error(`Record not found: ${patientId}`)

  const aliasIds = await mergedAliasIds(db, patientId)
  const closed = canWithOverrides(ctx.role, ctx.permissionOverrides, 'clinical:read:sensitive')
    ? new Set<string>()
    : await sensitiveVisitIds(db, patientId)
  const mayLeave = withoutVisits(closed)
  /** Rows of the merged set this person may hand over, all under the patient this bundle is about. */
  const ofThisPatient = async <T extends { patientId?: string; encounterId?: string }>(
    rows: Promise<T[]>,
  ): Promise<T[]> =>
    mayLeave(await rows).map((row) => (row.patientId === patientId ? row : { ...row, patientId }))

  // `patientId` stays cleartext (hence the index), but clinical content — encounter `type`,
  // observation `value`, report `narrative` — lives only in the `enc` envelope, so each table is
  // reopened via its repository rather than read raw.
  const [
    pregnancies,
    visits,
    observations,
    allergies,
    reports,
    attachments,
    appointments,
    invoices,
    procedures,
    deliveries,
    immunizations,
    conditions,
    prescriptions,
    medicationStatements,
    movements,
    consents,
    filledForms,
    mother,
  ] = await Promise.all([
    ofThisPatient(hydrateByPatient(db.pregnancies, aliasIds, repos.pregnancies)),
    ofThisPatient(hydrateByPatient(db.encounters, aliasIds, repos.encounters)),
    ofThisPatient(hydrateByPatient(db.observations, aliasIds, repos.observations)),
    ofThisPatient(listPatientAllergies(db, repos, patientId)),
    ofThisPatient(hydrateByPatient(db.clinicalReports, aliasIds, repos.reports)),
    ofThisPatient(hydrateByPatient(db.attachments, aliasIds, repos.attachments)),
    ofThisPatient(hydrateByPatient(db.appointments, aliasIds, repos.appointments)),
    ofThisPatient(hydrateByPatient(db.invoices, aliasIds, repos.invoices)),
    ofThisPatient(hydrateByPatient(db.procedures, aliasIds, repos.procedures)),
    // Deliveries map to a Procedure entry in the bundle.
    ofThisPatient(hydrateByPatient(db.deliveries, aliasIds, repos.deliveries)),
    ofThisPatient(hydrateByPatient(db.immunizations, aliasIds, repos.immunizations)),
    ofThisPatient(hydrateByPatient(db.conditions, aliasIds, repos.conditions)),
    ofThisPatient(hydrateByPatient(db.prescriptions, aliasIds, repos.prescriptions)),
    ofThisPatient(hydrateByPatient(db.medicationStatements, aliasIds, repos.medicationStatements)),
    ofThisPatient(hydratePatientStockDispenses(db, repos, aliasIds)),
    ofThisPatient(listPatientConsents(db, repos, patientId)),
    // Each response embeds the frozen FormDefinition for its (code, version), not the current
    // catalogue, so a QuestionnaireResponse always matches the questions it was answered against.
    hydratePatientForms(db, repos, aliasIds),
    // Only the forward link (child → mother) is projected as a RelatedPerson; a consumer
    // reconstructs siblings from each child's own entry.
    resolveMother(repos, patient),
  ])

  const encounters = visits.filter((v) => !closed.has(v.id))
  const forms = filledForms.filter(
    ({ response }) => response.encounterId == null || !closed.has(response.encounterId),
  )
  // A dispense names its medicine: it stays with the prescription it served.
  const handedOver = new Set(prescriptions.map((rx) => rx.id))
  const stockMovements = movements.filter(
    (m) => closed.size === 0 || m.prescriptionId == null || handedOver.has(m.prescriptionId),
  )

  // A correction cut before voiding leaves the old row live; drop it the same way clinical readers do.
  const liveObservations = withoutSuperseded(observations)

  // Deterministic order (reproducible bundles, stable diffs): by clinical date then id.
  pregnancies.sort((a, b) => cmp(a.id, b.id))
  encounters.sort((a, b) => cmp(a.periodStart, b.periodStart) || cmp(a.id, b.id))
  liveObservations.sort((a, b) => cmp(a.effectiveDateTime, b.effectiveDateTime) || cmp(a.id, b.id))
  reports.sort(
    (a, b) => cmp(a.finalizedAt ?? a.createdAt, b.finalizedAt ?? b.createdAt) || cmp(a.id, b.id),
  )
  attachments.sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id))
  appointments.sort((a, b) => cmp(a.scheduledStart, b.scheduledStart) || cmp(a.id, b.id))
  invoices.sort((a, b) => cmp(a.issuedAt, b.issuedAt) || cmp(a.id, b.id))
  procedures.sort((a, b) => cmp(a.performedAt, b.performedAt) || cmp(a.id, b.id))
  // By the clinical instant of the birth (or, while still in labour, its onset), then id.
  deliveries.sort(
    (a, b) =>
      cmp(a.deliveredAt ?? a.laborOnsetAt ?? '', b.deliveredAt ?? b.laborOnsetAt ?? '') ||
      cmp(a.id, b.id),
  )
  immunizations.sort((a, b) => cmp(a.administeredAt, b.administeredAt) || cmp(a.id, b.id))
  conditions.sort((a, b) => cmp(a.recordedAt, b.recordedAt) || cmp(a.id, b.id))
  prescriptions.sort((a, b) => cmp(a.prescribedAt, b.prescribedAt) || cmp(a.id, b.id))
  medicationStatements.sort((a, b) => cmp(a.recordedAt, b.recordedAt) || cmp(a.id, b.id))
  stockMovements.sort((a, b) => cmp(a.at, b.at) || cmp(a.id, b.id))
  consents.sort((a, b) => cmp(a.effectiveDate, b.effectiveDate) || cmp(a.id, b.id))
  forms.sort((a, b) => cmp(a.response.id, b.response.id))

  // ICD-10 diagnosis candidates are withheld from this export until clinically validated; local
  // code and label stay in the care record. Candidate LOINC, CVX and ICHI codings wait
  // behind the same gate.
  const disclose = mayDiscloseDiagnosisCodes()
  const bundle = buildPatientBundle(patient, pregnancies, encounters, liveObservations, {
    emitStandardDiagnosisCodes: disclose,
    emitCandidateCodings: disclose,
    allergies,
    reports,
    attachments,
    appointments,
    invoices,
    procedures,
    deliveries,
    immunizations,
    conditions,
    prescriptions,
    medicationStatements,
    stockMovements,
    consents,
    forms: forms.map((f) => ({ ...f, response: { ...f.response, patientId } })),
    mother,
  })
  const diagnosisCodesWithheld = disclose
    ? 0
    : codedDiagnoses(liveObservations).filter((d) => d.icd10).length

  await tracePatientExport(db, repos, ctx.actor, patient, justification)

  return {
    patient,
    bundle,
    observationCount: liveObservations.length,
    reportCount: reports.length,
    documentCount: attachments.length,
    formResponseCount: forms.length,
    diagnosisCodesWithheld,
  }
}

/**
 * An identifying export is a traceable action (§7.2); fail-closed — if the trace cannot be recorded,
 * nothing is exported.
 */
export async function tracePatientExport(
  db: KenelafiaDB,
  repos: Repositories,
  actor: AccessActor,
  patient: Patient,
  reason: string,
): Promise<void> {
  await logAccess(
    db,
    {
      actor,
      action: 'export',
      targetType: 'Patient',
      targetId: patient.id,
      targetLabel: patient.readableId,
      reason,
    },
    repos.keyProvider,
  )
}

/** Total string comparator (returns 0 on equality) for stable deterministic sort. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Selects a patient's active rows on the `[del+patientId]` index, then re-opens them one by one
 * via the repository, which alone holds the DEK.
 *
 * A row deleted between the two steps is dropped silently; an unreadable row propagates the
 * repository's error — a frank failure beats a bundle that claims completeness while quietly
 * missing resources.
 */
async function hydrateByPatient<T extends object>(
  table: {
    where(index: string): { anyOf(keys: [number, string][]): { toArray(): Promise<T[]> } }
  },
  patientIds: readonly string[],
  repo: { hydrateRows(rows: readonly T[]): Promise<T[]> },
): Promise<T[]> {
  const rows = await table
    .where('[del+patientId]')
    .anyOf(patientIds.map((id): [number, string] => [0, id]))
    .toArray()
  return repo.hydrateRows(rows)
}

/**
 * Patient-scoped stock dispenses for FHIR `MedicationDispense`.
 *
 * `stockMovements` indexes `patientId` alone (no `[del+patientId]` composite) — same shape as
 * `formResponses`. Re-open through the repository so sealed lot / reason fields hydrate.
 */
async function hydratePatientStockDispenses(
  db: KenelafiaDB,
  repos: Repositories,
  patientIds: readonly string[],
): Promise<StockMovement[]> {
  const rows = await db.stockMovements
    .where('patientId')
    .anyOf(patientIds)
    .filter((r) => r.del === 0)
    .toArray()
  return (await repos.stockMovements.hydrateRows(rows)).filter((m) => m.type === 'dispense')
}

/**
 * A patient's filled forms, each paired with the frozen definition it was answered under.
 *
 * `formResponses` has no `[del+patientId]` composite index, so it's read on `patientId` with a
 * `del` filter rather than through `hydrateByPatient`; `answers` is sealed, so each row is
 * re-opened through the repository. The definition is resolved once per (`code`, `formVersion`):
 * a response whose frozen definition is missing is a data inconsistency and fails loudly rather
 * than shipping a QuestionnaireResponse with no snapshot.
 */
async function hydratePatientForms(
  db: KenelafiaDB,
  repos: Repositories,
  patientIds: readonly string[],
): Promise<{ response: FormResponse; definition: FormDefinition }[]> {
  const rows = await db.formResponses
    .where('patientId')
    .anyOf(patientIds)
    .filter((r) => r.del === 0)
    .toArray()
  const definitionByVersion = new Map<string, FormDefinition>()
  const out: { response: FormResponse; definition: FormDefinition }[] = []
  for (const row of rows) {
    // Vanished between select and hydrate (concurrent delete): dropped, like hydrateByPatient.
    const response = await repos.formResponses.get(row.id)
    if (!response) continue
    const key = `${response.formCode}@${response.formVersion}`
    let definition = definitionByVersion.get(key)
    if (!definition) {
      const defRow = await db.formDefinitions
        .where('[code+formVersion]')
        .equals([response.formCode, response.formVersion])
        .first()
      const entity = defRow ? await repos.formDefinitions.get(defRow.id) : undefined
      if (!entity) {
        throw new Error(
          `Form response ${response.id} references form ${response.formCode} v${response.formVersion} ` +
            `whose frozen definition is missing — cannot embed the questionnaire snapshot.`,
        )
      }
      definition = entity.definition
      definitionByVersion.set(key, definition)
    }
    out.push({ response, definition })
  }
  return out
}

/** Visits marked sensitive in the merged record, deleted ones included: their rows may remain. */
export async function sensitiveVisitIds(
  db: KenelafiaDB,
  patientId: string,
): Promise<ReadonlySet<string>> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const visits = await db.encounters
    .where('[del+patientId]')
    .anyOf(
      aliasIds.flatMap((id): [number, string][] => [
        [0, id],
        [1, id],
      ]),
    )
    .toArray()
  return new Set(visits.filter(isSensitiveEncounter).map((v) => v.id))
}

/** Keeps the rows noted outside these visits. */
export const withoutVisits =
  (visits: ReadonlySet<string>) =>
  <T extends { encounterId?: string }>(rows: readonly T[]): T[] =>
    rows.filter((row) => row.encounterId == null || !visits.has(row.encounterId))
