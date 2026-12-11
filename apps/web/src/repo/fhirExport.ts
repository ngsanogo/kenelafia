import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import { assertPermissionForContext, type Role } from '@kenelafia/api-contract'
import { logAccess, type AccessActor } from './accessLog'
import { buildPatientBundle, type FhirBundle } from '@/fhir/resources'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'
import { codedDiagnoses } from './researchData'
import { listPatientAllergies } from './allergies'
import { resolveMother } from './patientFamily'
import type { FormResponse, Patient, StockMovement, Consent } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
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
 * via `logAccess`. Merge aliases are not swept — each resource carries exactly `patientId`, so the
 * bundle stays referentially coherent (see `buildPatientBundle`).
 */

export interface FhirExportContext {
  role: Role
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

  // `patientId` stays cleartext (hence the index), but clinical content — encounter `type`,
  // observation `value`, report `narrative` — lives only in the `enc` envelope, so each table is
  // reopened via its repository rather than read raw.
  const [
    pregnancies,
    encounters,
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
    stockMovements,
    consents,
    forms,
    mother,
  ] = await Promise.all([
    hydrateByPatient(db.pregnancies, patientId, repos.pregnancies),
    hydrateByPatient(db.encounters, patientId, repos.encounters),
    hydrateByPatient(db.observations, patientId, repos.observations),
    listPatientAllergies(db, repos, patientId),
    hydrateByPatient(db.clinicalReports, patientId, repos.reports),
    hydrateByPatient(db.attachments, patientId, repos.attachments),
    hydrateByPatient(db.appointments, patientId, repos.appointments),
    hydrateByPatient(db.invoices, patientId, repos.invoices),
    hydrateByPatient(db.procedures, patientId, repos.procedures),
    // Deliveries map to a Procedure entry in the bundle.
    hydrateByPatient(db.deliveries, patientId, repos.deliveries),
    hydrateByPatient(db.immunizations, patientId, repos.immunizations),
    hydrateByPatient(db.conditions, patientId, repos.conditions),
    hydrateByPatient(db.prescriptions, patientId, repos.prescriptions),
    hydrateByPatient(db.medicationStatements, patientId, repos.medicationStatements),
    hydratePatientStockDispenses(db, repos, patientId),
    // listPatientConsents unions merge aliases so a refusal recorded on an absorbed duplicate
    // still surfaces; patientId is remapped onto the survivor below for a self-consistent bundle.
    listPatientConsents(db, repos, patientId),
    // Each response embeds the frozen FormDefinition for its (code, version), not the current
    // catalogue, so a QuestionnaireResponse always matches the questions it was answered against.
    hydratePatientForms(db, repos, patientId),
    // Only the forward link (child → mother) is projected as a RelatedPerson; a consumer
    // reconstructs siblings from each child's own entry.
    resolveMother(repos, patient),
  ])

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
  // Remap absorbed-alias consents onto the chart patient so Patient/Consent refs stay coherent
  // (merge never repoints rows). Resource ids and the append-only chain stay intact.
  const chartConsents: Consent[] = consents.map((c) =>
    c.patientId === patientId ? c : { ...c, patientId },
  )
  chartConsents.sort((a, b) => cmp(a.effectiveDate, b.effectiveDate) || cmp(a.id, b.id))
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
    consents: chartConsents,
    forms,
    mother,
  })
  const diagnosisCodesWithheld = disclose
    ? 0
    : codedDiagnoses(liveObservations).filter((d) => d.icd10).length

  // An identifying export is a traceable action (§7.2); fail-closed — if the trace cannot be
  // recorded, the record is not exported.
  await logAccess(
    db,
    {
      actor: ctx.actor,
      action: 'export',
      targetType: 'Patient',
      targetId: patient.id,
      targetLabel: patient.readableId,
      reason: justification,
    },
    repos.keyProvider,
  )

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
    where(index: string): { equals(key: [number, string]): { toArray(): Promise<T[]> } }
  },
  patientId: string,
  repo: { hydrateRows(rows: readonly T[]): Promise<T[]> },
): Promise<T[]> {
  const rows = await table.where('[del+patientId]').equals([0, patientId]).toArray()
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
  patientId: string,
): Promise<StockMovement[]> {
  const rows = await db.stockMovements
    .where('patientId')
    .equals(patientId)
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
  patientId: string,
): Promise<{ response: FormResponse; definition: FormDefinition }[]> {
  const rows = await db.formResponses
    .where('patientId')
    .equals(patientId)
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
