import type {
  AllergyIntolerance,
  Appointment,
  Attachment,
  ClinicalReport,
  Consent,
  Condition,
  Delivery,
  Encounter,
  FormResponse,
  Immunization,
  Invoice,
  MedicationStatement,
  Observation,
  Patient,
  Pregnancy,
  Prescription,
  Procedure,
  StockMovement,
} from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { IG_PROFILE_NAME } from '@kenelafia/domain/fhir/namespace'
import { supersededPrescriptionIds } from '@kenelafia/domain/prescription'
import { allergySummaryToFhir, allergyToFhir } from '../allergy'
import { unlistedAllergySummary } from '@/clinical/allergySummary'
import type { FhirBundle, FhirBundleEntry, FhirProjectionOptions, FhirResource } from './types'
import { fhirEntry, transactionBundle } from './common'
import {
  patientToFhir,
  motherRelatedPersonToFhir,
  pregnancyToFhir,
  encounterToFhir,
  observationToFhir,
  procedureToFhir,
  deliveryToFhir,
  conditionToFhir,
  immunizationToFhir,
} from './clinical'
import { prescriptionToFhir, medicationDispenseToFhir, medicationStatementToFhir } from './medication'
import { consentToFhir } from './consent'
import { clinicalReportToFhir, attachmentToFhir } from './documents'
import { appointmentToFhir } from './appointment'
import { coverageToFhir, invoiceToFhir } from './billing'
import { formDefinitionToFhir, formResponseToFhir } from './forms'

/**
 * Transaction bundle "1 ANC visit = 1 bundle": Encounter + its Observations (+ optionally upstream
 * Patient/Pregnancy). PUT by stable UUID → idempotent, no placeholder resolution.
 */
export function buildEncounterBundle(
  encounter: Encounter,
  observations: Observation[],
  context?: { patient?: Patient; pregnancy?: Pregnancy },
): FhirBundle {
  // Anti-dangling-reference guard: "1 visit = 1 bundle" only makes sense if all references
  // resolve INSIDE the bundle. Fail loudly (never a silently inconsistent bundle).
  if (context?.patient && context.patient.id !== encounter.patientId) {
    throw new Error(`Bundle patient ${context.patient.id} ≠ visit patient ${encounter.patientId}.`)
  }
  if (context?.pregnancy) {
    if (context.pregnancy.id !== encounter.pregnancyId) {
      throw new Error(
        `Bundle pregnancy ${context.pregnancy.id} ≠ visit pregnancy ${encounter.pregnancyId ?? '(none)'}.`,
      )
    }
    if (context.pregnancy.patientId !== encounter.patientId) {
      throw new Error(`Pregnancy ${context.pregnancy.id} linked to a different patient than the visit.`)
    }
  }
  for (const o of observations) {
    if (o.encounterId !== encounter.id) {
      throw new Error(
        `Observation ${o.id} references Encounter ${o.encounterId} outside bundle (expected ${encounter.id}).`,
      )
    }
    if (o.patientId !== encounter.patientId) {
      throw new Error(
        `Observation ${o.id} references Patient ${o.patientId} outside bundle (expected ${encounter.patientId}).`,
      )
    }
    if (context?.pregnancy && o.pregnancyId && o.pregnancyId !== context.pregnancy.id) {
      throw new Error(`Observation ${o.id} linked to a different pregnancy than the bundle.`)
    }
  }

  const entries: FhirBundleEntry[] = []
  if (context?.patient) entries.push(fhirEntry(patientToFhir(context.patient)))
  if (context?.pregnancy) entries.push(fhirEntry(pregnancyToFhir(context.pregnancy)))
  entries.push(fhirEntry(encounterToFhir(encounter)))
  for (const o of observations) entries.push(fhirEntry(observationToFhir(o)))
  return transactionBundle(entries, IG_PROFILE_NAME.cpnEncounter)
}

/**
 * "COMPLETE PATIENT CHART" bundle (step 1.10): Patient + pregnancies + visits + observations.
 * Export/interop boundary (transfer, referral letter, reference), idempotent snapshot (PUT by stable
 * UUID) and SELF-CONSISTENT — a referentially intact FHIR receiver imports the ENTIRE transaction.
 * Two reference treatments by nature:
 *  - STRUCTURAL references (patient / visit / pregnancy): an orphan signals a data BUG
 *    ⇒ fail LOUDLY (never a silently inconsistent bundle);
 *  - PROVENANCE link `derivedFrom` (corrected measure → prior version): that version is
 *    intentionally soft-deleted, therefore ABSENT from snapshot ⇒ drop link during export (provenance
 *    remains in HLC metadata). Without this, EVERY correction would produce an unresolvable reference
 *    (unlike server sync, where `observationToFhir` keeps `derivedFrom` because the server already
 *    has the prior version).
 * Every resource must already be under `patient`: the caller hands over the rows of absorbed
 * duplicates with the surviving patient's id (`repo/fhirExport`).
 * Caller supplies ordered entries.
 */
export function buildPatientBundle(
  patient: Patient,
  pregnancies: Pregnancy[],
  encounters: Encounter[],
  observations: Observation[],
  opts?: FhirProjectionOptions & {
    allergies?: AllergyIntolerance[]
    reports?: ClinicalReport[]
    attachments?: Attachment[]
    /** Scheduled appointments → FHIR `Appointment`. */
    appointments?: Appointment[]
    /** Issued invoices → FHIR `Invoice`. */
    invoices?: Invoice[]
    /** Performed acts → FHIR `Procedure`. */
    procedures?: Procedure[]
    /** Deliveries → FHIR `Procedure` (the delivery act, subject = the mother). */
    deliveries?: Delivery[]
    /** Administered vaccine doses → FHIR `Immunization`. */
    immunizations?: Immunization[]
    /** Curated problems → FHIR `Condition`. */
    conditions?: Condition[]
    /** Prescriptions → FHIR `MedicationRequest` (one per line). */
    prescriptions?: Prescription[]
    /** Treatments taken outside our prescriptions → FHIR `MedicationStatement`. */
    medicationStatements?: MedicationStatement[]
    /**
     * Prescription-linked stock dispenses → FHIR `MedicationDispense`. Only `type === 'dispense'`
     * rows with a prescription link are projected; the authorizing MedicationRequest must be in
     * `prescriptions` (fail loud on an orphan link).
     */
    stockMovements?: StockMovement[]
    /**
     * Append-only consent decisions → FHIR `Consent`.
     */
    consents?: Consent[]
    /** The patient's mother (already resolved through merge) → a RelatedPerson entry. */
    mother?: Patient
    /**
     * Filled form responses of this record → one FHIR `QuestionnaireResponse` each (embedding its
     * frozen definition snapshot), plus one standalone `Questionnaire` per distinct (code, version)
     * used. `definition` is the FROZEN snapshot the response was filled under, read by the caller
     * from the stored `FormDefinitionEntity` — never the current catalogue.
     */
    forms?: { response: FormResponse; definition: FormDefinition }[]
  },
): FhirBundle {
  const pregIds = new Set(pregnancies.map((p) => p.id))
  const encIds = new Set(encounters.map((e) => e.id))
  const obsIds = new Set(observations.map((o) => o.id))
  const allergies = opts?.allergies ?? []
  const reports = opts?.reports ?? []
  const attachments = opts?.attachments ?? []
  const appointments = opts?.appointments ?? []
  const invoices = opts?.invoices ?? []
  const procedures = opts?.procedures ?? []
  const deliveries = opts?.deliveries ?? []
  const immunizations = opts?.immunizations ?? []
  const conditions = opts?.conditions ?? []
  const prescriptions = opts?.prescriptions ?? []
  const medicationStatements = opts?.medicationStatements ?? []
  const stockMovements = opts?.stockMovements ?? []
  const consents = opts?.consents ?? []
  const forms = opts?.forms ?? []
  const reportIds = new Set(reports.map((r) => r.id))
  const prescriptionIds = new Set(prescriptions.map((p) => p.id))
  const consentIds = new Set(consents.map((c) => c.id))
  for (const pg of pregnancies) {
    if (pg.patientId !== patient.id)
      throw new Error(
        `Pregnancy ${pg.id} linked to a different patient than the record (${patient.id}).`,
      )
  }
  for (const e of encounters) {
    if (e.patientId !== patient.id)
      throw new Error(`Encounter ${e.id} linked to a different patient than the record (${patient.id}).`)
    if (e.pregnancyId && !pregIds.has(e.pregnancyId))
      throw new Error(`Encounter ${e.id} references pregnancy ${e.pregnancyId} missing from bundle.`)
  }
  for (const o of observations) {
    if (o.patientId !== patient.id)
      throw new Error(
        `Observation ${o.id} linked to a different patient than the record (${patient.id}).`,
      )
    if (!encIds.has(o.encounterId))
      throw new Error(`Observation ${o.id} references encounter ${o.encounterId} missing from bundle.`)
    if (o.pregnancyId && !pregIds.has(o.pregnancyId))
      throw new Error(`Observation ${o.id} references pregnancy ${o.pregnancyId} missing from bundle.`)
  }
  for (const a of allergies) {
    if (a.patientId !== patient.id)
      throw new Error(`Allergy ${a.id} linked to a different patient than the record (${patient.id}).`)
    if (a.encounterId && !encIds.has(a.encounterId))
      throw new Error(`Allergy ${a.id} references encounter ${a.encounterId} missing from bundle.`)
  }
  // Reports / attachments: patient link is STRUCTURAL (orphan = data bug
  // ⇒ loud failure). `encounterId` link is OPTIONAL and may dangle
  // legitimately (encounter soft-deleted later): prune below rather than fail.
  for (const rep of reports) {
    if (rep.patientId !== patient.id)
      throw new Error(`Report ${rep.id} linked to a different patient than the record (${patient.id}).`)
  }
  for (const at of attachments) {
    if (at.patientId !== patient.id)
      throw new Error(`Document ${at.id} linked to a different patient than the record (${patient.id}).`)
  }
  for (const ap of appointments) {
    if (ap.patientId !== patient.id)
      throw new Error(
        `Appointment ${ap.id} linked to a different patient than the record (${patient.id}).`,
      )
  }
  for (const inv of invoices) {
    if (inv.patientId !== patient.id)
      throw new Error(`Invoice ${inv.id} linked to a different patient than the record (${patient.id}).`)
  }
  for (const c of conditions) {
    if (c.patientId !== patient.id)
      throw new Error(`Condition ${c.id} linked to a different patient than the record (${patient.id}).`)
  }
  for (const im of immunizations) {
    if (im.patientId !== patient.id)
      throw new Error(
        `Immunization ${im.id} linked to a different patient than the record (${patient.id}).`,
      )
  }
  for (const pr of procedures) {
    if (pr.patientId !== patient.id)
      throw new Error(
        `Procedure ${pr.id} linked to a different patient than the record (${patient.id}).`,
      )
  }
  for (const d of deliveries) {
    if (d.patientId !== patient.id)
      throw new Error(`Delivery ${d.id} linked to a different patient than the record (${patient.id}).`)
  }
  for (const { response } of forms) {
    if (response.patientId !== patient.id)
      throw new Error(
        `Form response ${response.id} linked to a different patient than the record (${patient.id}).`,
      )
  }
  for (const rx of prescriptions) {
    if (rx.patientId !== patient.id)
      throw new Error(
        `Prescription ${rx.id} linked to a different patient than the record (${patient.id}).`,
      )
  }
  for (const m of stockMovements) {
    if (m.patientId && m.patientId !== patient.id)
      throw new Error(
        `StockMovement ${m.id} linked to a different patient than the record (${patient.id}).`,
      )
    if (m.type === 'dispense' && m.prescriptionId && !prescriptionIds.has(m.prescriptionId))
      throw new Error(
        `StockMovement ${m.id} references prescription ${m.prescriptionId} missing from bundle.`,
      )
  }
  for (const c of consents) {
    if (c.patientId !== patient.id)
      throw new Error(`Consent ${c.id} linked to a different patient than the record (${patient.id}).`)
  }

  const entries: FhirBundleEntry[] = [fhirEntry(patientToFhir(patient))]
  // Structured coverage (self-pay / AMO / mutual…) as a FHIR Coverage, when present.
  const coverage = coverageToFhir(patient)
  if (coverage) entries.push(fhirEntry(coverage))
  // Parentage: the mother as a RelatedPerson OF this patient. Guarded against a self-reference — the
  // caller resolves through merge, but the pure builder does not trust its input on identity.
  if (opts?.mother && opts.mother.id !== patient.id) {
    entries.push(fhirEntry(motherRelatedPersonToFhir(patient, opts.mother)))
  }
  for (const a of allergies) entries.push(fhirEntry(allergyToFhir(a)))
  // Against the active ones, as on screen: a resolved allergy does not answer for a text that stands.
  const allergySummary = unlistedAllergySummary(
    patient,
    allergies.filter((a) => a.clinicalStatus === 'active'),
  )
  if (allergySummary) entries.push(fhirEntry(allergySummaryToFhir(patient.id, allergySummary)))
  for (const pg of pregnancies) entries.push(fhirEntry(pregnancyToFhir(pg)))
  for (const e of encounters) entries.push(fhirEntry(encounterToFhir(e)))
  for (const o of observations) {
    const res = observationToFhir(o, opts)
    // Prune dangling provenance link: prior version of a corrected measure is
    // soft-deleted (absent from snapshot) → remove to keep bundle self-consistent.
    if (o.supersedes && !obsIds.has(o.supersedes)) delete res.derivedFrom
    entries.push(fhirEntry(res))
  }
  // Signed reports (DocumentReference) — embedded narrative. Prune encounter reference if
  // missing from snapshot, and `replaces` if amendment replaces a report
  // itself soft-deleted (absent) — same logic as corrected measure `derivedFrom`.
  for (const rep of reports) {
    const res = clinicalReportToFhir(rep)
    if (rep.encounterId && !encIds.has(rep.encounterId)) delete res.context
    if (rep.supersedes && !reportIds.has(rep.supersedes)) delete res.relatesTo
    entries.push(fhirEntry(res))
  }
  // Attachments (metadata DocumentReference) — local bytes not embedded.
  for (const at of attachments) {
    const res = attachmentToFhir(at)
    if (at.encounterId && !encIds.has(at.encounterId)) delete res.context
    entries.push(fhirEntry(res))
  }
  // Performed acts. Encounter reference pruned when the consultation is absent from the snapshot,
  // exactly like reports and attachments — a dangling reference makes the bundle non-self-consistent.
  for (const pr of procedures) {
    const res = procedureToFhir(pr, opts)
    if (pr.encounterId && !encIds.has(pr.encounterId)) delete res.encounter
    entries.push(fhirEntry(res))
  }
  // Deliveries as the delivery-act `Procedure`. Encounter reference pruned when the birth's visit is
  // absent from the snapshot, exactly like performed acts — a dangling reference would make the
  // bundle non-self-consistent.
  for (const d of deliveries) {
    const res = deliveryToFhir(d)
    if (d.encounterId && !encIds.has(d.encounterId)) delete res.encounter
    entries.push(fhirEntry(res))
  }
  for (const c of conditions) {
    const res = conditionToFhir(c, opts)
    if (c.encounterId && !encIds.has(c.encounterId)) delete res.encounter
    entries.push(fhirEntry(res))
  }
  for (const im of immunizations) {
    const res = immunizationToFhir(im, opts)
    if (im.encounterId && !encIds.has(im.encounterId)) delete res.encounter
    entries.push(fhirEntry(res))
  }
  // Medication circuit: requests first so authorizingPrescription references
  // resolve inside the same transaction bundle, then linked dispenses from the stock journal.
  const rxById = new Map(prescriptions.map((p) => [p.id, p]))
  const supersededRx = supersededPrescriptionIds(prescriptions)
  for (const rx of prescriptions) {
    for (const res of prescriptionToFhir(rx, { superseded: supersededRx.has(rx.id) })) {
      if (rx.encounterId && !encIds.has(rx.encounterId)) delete res.encounter
      // Same pruning as a report's `relatesTo`: the replaced prescription may sit outside the export.
      if (rx.supersedes && !rxById.get(rx.supersedes)?.lines.length) delete res.priorPrescription
      entries.push(fhirEntry(res))
    }
  }
  for (const ms of medicationStatements) {
    const res = medicationStatementToFhir(ms)
    if (ms.encounterId && !encIds.has(ms.encounterId)) delete res.context
    entries.push(fhirEntry(res))
  }
  for (const m of stockMovements) {
    if (m.type !== 'dispense' || !m.prescriptionId || m.prescriptionLineIndex == null) continue
    const rx = rxById.get(m.prescriptionId)
    if (!rx) {
      throw new Error(
        `StockMovement ${m.id} references prescription ${m.prescriptionId} missing from bundle.`,
      )
    }
    const line = rx.lines[m.prescriptionLineIndex]
    if (!line) {
      throw new Error(
        `StockMovement ${m.id} references missing line ${m.prescriptionLineIndex} on prescription ${m.prescriptionId}.`,
      )
    }
    const res = medicationDispenseToFhir(m, line)
    if (res) entries.push(fhirEntry(res))
  }
  // Consent history: full append-only chain. Prune `sourceReference` when the
  // superseded decision is absent from the snapshot (soft-deleted prior), same posture as
  // Observation.derivedFrom.
  for (const c of consents) {
    const res = consentToFhir(c)
    if (c.supersedes && !consentIds.has(c.supersedes)) delete res.sourceReference
    entries.push(fhirEntry(res))
  }
  // Scheduling and billing: additive, sorted by the caller for stable bundles.
  for (const ap of appointments) entries.push(fhirEntry(appointmentToFhir(ap)))
  for (const inv of invoices) entries.push(fhirEntry(invoiceToFhir(inv)))
  // Filled forms: one standalone `Questionnaire` per DISTINCT (code, version) used, then one
  // `QuestionnaireResponse` per response (each embedding its own frozen snapshot). Questionnaires are
  // deduped and id-ordered; responses are sorted by the caller. The response's encounter link is
  // pruned when the visit is absent from the snapshot, exactly like reports/attachments.
  const questionnaires = new Map<string, FhirResource>()
  for (const { definition } of forms) {
    const q = formDefinitionToFhir(definition)
    if (!questionnaires.has(q.id)) questionnaires.set(q.id, q)
  }
  for (const q of [...questionnaires.values()].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )) {
    entries.push(fhirEntry(q))
  }
  for (const { response, definition } of forms) {
    const res = formResponseToFhir(response, definition)
    if (!encIds.has(response.encounterId)) delete res.encounter
    entries.push(fhirEntry(res))
  }
  return transactionBundle(entries, IG_PROFILE_NAME.patientRecord)
}
