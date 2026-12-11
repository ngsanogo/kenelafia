import type { KenelafiaDB } from '@/repo/db/schema'
import type { ReadGuard, ReadScope } from '@/auth/readGuard'
import type { Repositories } from './repositories'
import { mergedAliasIds } from './patients'
import type {
  AllergyIntolerance,
  Condition,
  Consent,
  Delivery,
  Encounter,
  Immunization,
  Observation,
  Prescription,
  Procedure,
  Patient,
  Pregnancy,
  UncodedTerm,
} from '@kenelafia/domain/entities'
import { diagnosisIcd10, historyConceptCodes, isDiagnosisConcept } from '@/clinical/registry'
import type { ResearchDiagnosis } from '@/reports/researchExport'
import { exportableClinicalObservations } from '@/omop/clinicalFacts'
import { isEligibleForResearch } from '@kenelafia/domain/consent'
import { ageYears } from '@kenelafia/domain/birthDate'
import type { CohortSubject } from '@/reports/cohort'

/**
 * Non-identifying-oriented research data load: per active patient, their observations, pregnancies,
 * and consents. SSOT shared by the cohort preview (`repo/cohort.ts`) and the pseudonymized export
 * (`repo/researchExport.ts`) — one way to read, group, and project the database.
 */

export interface PatientBundle {
  patient: Patient
  observations: Observation[]
  encounters: Encounter[]
  pregnancies: Pregnancy[]
  consents: Consent[]
  allergies: AllergyIntolerance[]
  /** Prescriptions — medication exposure. */
  prescriptions: Prescription[]
  /** Administered vaccine doses — OMOP `drug_exposure`. */
  immunizations: Immunization[]
  /** Performed acts — surgical/obstetric/nursing activity. */
  procedures: Procedure[]
  /** Completed deliveries — maternal act → OMOP `procedure_occurrence`. */
  deliveries: Delivery[]
  /** Curated problem list — OMOP `condition_occurrence` beside visit diagnoses. */
  conditions: Condition[]
  /** Free-text terms the pack could not code; only the `mapped` ones become facts. */
  uncodedTerms: UncodedTerm[]
}

/**
 * Decrypts a list of rows read from a Dexie index.
 *
 * `sealOptions.ts` leaves most entities only their FKs and a few cleartext fields at rest — e.g.
 * patient `readableId`/`mergedInto`, with `gender`, `birthDate`, `region` in the envelope. Without
 * this step, bundles carry no demographics and no consent decision, so `researchEligible` is
 * always false: the failure is safe (nothing leaks) but silently drops every patient from export.
 */
function keep<T>(xs: readonly (T | undefined)[]): T[] {
  return xs.filter((x): x is T => x != null)
}

/**
 * Elevation of the de-identification pipeline — the equivalent of a `SECURITY DEFINER`.
 *
 * `research:read` is a right of its own: an account can hold it while never otherwise reading
 * identifying data, yet this pipeline must read identifying rows to remove them. The contract is
 * to verify the caller's own `research:read` first, then elevate to do the work — only
 * pseudonymized projections (`projectCohortSubject`) come back out. Refusing happens before any
 * elevation, so this is the opposite of a back door.
 */
const RESEARCH_DEIDENT_SCOPE = {
  kind: 'system',
  reason: 'research: read identifying data ONLY to pseudonymize it',
  permits: ['patient:read', 'clinical:read'],
} as const satisfies Extract<ReadScope, { kind: 'system' }>

export interface LoadPatientBundlesOptions {
  /**
   * Hard cap on patients hydrated into bundles. Facility-scale exports stay unbounded by default;
   * pass a limit for previews / low-end tablets so decrypt work cannot explode.
   */
  patientLimit?: number
}

export async function loadPatientBundles(
  db: KenelafiaDB,
  repos: Repositories,
  readGuard?: ReadGuard,
  options?: LoadPatientBundlesOptions,
): Promise<PatientBundle[]> {
  // Entry right into the pipeline is `research:read` — never `patient:read`.
  readGuard?.assert('research:read')
  return readGuard
    ? readGuard.runAsSystem(RESEARCH_DEIDENT_SCOPE, () => readBundles(db, repos, options))
    : readBundles(db, repos, options)
}

async function readBundles(
  db: KenelafiaDB,
  repos: Repositories,
  options?: LoadPatientBundlesOptions,
): Promise<PatientBundle[]> {
  // Select on the cleartext index (`del`); decryption delegated to the repository: it alone opens `enc`.
  const [
    rawPatientsAll,
    rawObs,
    rawEnc,
    rawPreg,
    rawConsents,
    rawAllergies,
    rawPrescriptions,
    rawImmunizations,
    rawProcedures,
    rawDeliveries,
    rawConditions,
    rawUncodedTerms,
  ] = await Promise.all([
    db.patients.where('del').equals(0).toArray(),
    db.observations.where('del').equals(0).toArray(),
    db.encounters.where('del').equals(0).toArray(),
    db.pregnancies.where('del').equals(0).toArray(),
    db.consents.where('del').equals(0).toArray(),
    db.allergies.where('del').equals(0).toArray(),
    db.prescriptions.where('del').equals(0).toArray(),
    db.immunizations.where('del').equals(0).toArray(),
    db.procedures.where('del').equals(0).toArray(),
    db.deliveries.where('del').equals(0).toArray(),
    db.conditions.where('del').equals(0).toArray(),
    db.uncodedTerms.where('del').equals(0).toArray(),
  ])
  const limit = options?.patientLimit
  const rawPatients =
    limit != null && Number.isFinite(limit) && limit >= 0
      ? rawPatientsAll.slice(0, Math.floor(limit))
      : rawPatientsAll
  // Dependents are still loaded in full then grouped — patientLimit caps decrypt of Patient rows
  // and the emitted bundles; cohort/export callers that need a slice should pass the limit.
  const [
    patients,
    observations,
    encounters,
    pregnancies,
    consents,
    allergies,
    prescriptions,
    immunizations,
    procedures,
    deliveries,
    conditions,
    uncodedTerms,
  ] = await Promise.all([
    repos.patients.hydrateRows(rawPatients).then(keep<Patient>),
    repos.observations.hydrateRows(rawObs).then(keep<Observation>),
    repos.encounters.hydrateRows(rawEnc).then(keep<Encounter>),
    repos.pregnancies.hydrateRows(rawPreg).then(keep<Pregnancy>),
    repos.consents.hydrateRows(rawConsents).then(keep<Consent>),
    repos.allergies.hydrateRows(rawAllergies).then(keep<AllergyIntolerance>),
    // `lines` (therefore medications) is sealed: the raw row would yield empty prescriptions.
    repos.prescriptions.hydrateRows(rawPrescriptions).then(keep<Prescription>),
    repos.immunizations.hydrateRows(rawImmunizations).then(keep<Immunization>),
    // `code`/`label` are sealed: the raw row would yield acts with no identity at all.
    repos.procedures.hydrateRows(rawProcedures).then(keep<Procedure>),
    // Delivery mode / births are sealed: the raw row would yield a labour with no act at all.
    repos.deliveries.hydrateRows(rawDeliveries).then(keep<Delivery>),
    // Problem code / ICD-10 are sealed: the raw row would yield problems with no identity.
    repos.conditions.hydrateRows(rawConditions).then(keep<Condition>),
    // `typedText`/`assignedCode` are sealed: the raw row would yield uncoded terms with no term.
    repos.uncodedTerms.hydrateRows(rawUncodedTerms).then(keep<UncodedTerm>),
  ])
  // A non-destructive patient merge tombstones the secondary (del=1, excluded from `patients`
  // above) but leaves its clinical rows under the secondary's patientId. Grouping by raw patientId
  // would then drop those rows from every cohort / FHIR / OMOP export, under-reporting the
  // survivor's history — so attribute each dependent row to its living survivor. `mergedInto` is a
  // clear, indexed field, so this walks the index without decryption.
  const survivorByAlias = new Map<string, string>()
  for (const survivor of rawPatients) {
    for (const aliasId of await mergedAliasIds(db, survivor.id)) {
      survivorByAlias.set(aliasId, survivor.id)
    }
  }
  const survivorOf = (patientId: string): string => survivorByAlias.get(patientId) ?? patientId

  const obsBy = groupBy(observations, (o) => survivorOf(o.patientId))
  const encBy = groupBy(encounters, (e) => survivorOf(e.patientId))
  const pregBy = groupBy(pregnancies, (p) => survivorOf(p.patientId))
  const consentBy = groupBy(consents, (c) => survivorOf(c.patientId))
  const allergyBy = groupBy(allergies, (a) => survivorOf(a.patientId))
  const prescriptionBy = groupBy(prescriptions, (pr) => survivorOf(pr.patientId))
  const immunizationBy = groupBy(immunizations, (i) => survivorOf(i.patientId))
  const procedureBy = groupBy(procedures, (p) => survivorOf(p.patientId))
  const deliveryBy = groupBy(deliveries, (d) => survivorOf(d.patientId))
  const conditionBy = groupBy(conditions, (c) => survivorOf(c.patientId))
  const uncodedTermBy = groupBy(uncodedTerms, (t) => survivorOf(t.patientId))
  return patients.map((patient) => ({
    patient,
    observations: obsBy.get(patient.id) ?? [],
    encounters: encBy.get(patient.id) ?? [],
    pregnancies: pregBy.get(patient.id) ?? [],
    consents: consentBy.get(patient.id) ?? [],
    allergies: allergyBy.get(patient.id) ?? [],
    prescriptions: prescriptionBy.get(patient.id) ?? [],
    immunizations: immunizationBy.get(patient.id) ?? [],
    procedures: procedureBy.get(patient.id) ?? [],
    deliveries: deliveryBy.get(patient.id) ?? [],
    conditions: conditionBy.get(patient.id) ?? [],
    uncodedTerms: uncodedTermBy.get(patient.id) ?? [],
  }))
}

/** Projects a patient into a non-identifying SUBJECT (cohort selection + research eligibility). */
export function projectCohortSubject(b: PatientBundle, at: Date, studyId?: string): CohortSubject {
  return {
    ageYears: b.patient.birthDate ? ageYears(b.patient.birthDate, at) : undefined,
    gender: b.patient.gender,
    pregnancyStatuses: b.pregnancies.map((pg) => pg.status),
    diagnosisCodes: diagnosisLocalCodes(b.observations),
    presentConcepts: [...new Set(b.observations.map((o) => o.conceptCode))],
    allergenCodes: [
      ...new Set(
        b.allergies.filter((a) => a.verificationStatus !== 'refuted').map((a) => a.allergenCode),
      ),
    ],
    historyCodes: historyValueCodes(b.observations),
    researchEligible: isEligibleForResearch(b.consents, studyId),
  }
}

/**
 * Value codes from coded history observations (concepts with `isHistory`) for a patient,
 * deduplicated. Supports multiple values (`string[]`) and single values (`string`). SSOT for
 * history-based cohort selection — relies on the `isHistory` flag, never a hard-coded concept code.
 */
export function historyValueCodes(observations: Observation[]): string[] {
  const historyConcepts = new Set(historyConceptCodes())
  const codes = new Set<string>()
  for (const o of observations) {
    if (o.status === 'entered-in-error') continue
    if (!historyConcepts.has(o.conceptCode)) continue
    if (Array.isArray(o.value)) {
      for (const v of o.value) if (typeof v === 'string' && v) codes.add(v)
    } else if (typeof o.value === 'string' && o.value) {
      codes.add(o.value)
    }
  }
  return [...codes]
}

/** Local codes of a patient's coded diagnoses (values of diagnosis observations). */
export function diagnosisLocalCodes(observations: Observation[]): string[] {
  const codes: string[] = []
  for (const o of observations) {
    if (isDiagnosisConcept(o.conceptCode) && typeof o.value === 'string') codes.push(o.value)
  }
  return codes
}

/** Exportable encounters (excluding cancelled, with start date). SSOT OMOP / FHIR boundary. */
function exportableEncounters(encounters: Encounter[]): Encounter[] {
  return encounters.filter((e) => e.status !== 'cancelled' && e.periodStart)
}

/**
 * Labour encounters still open on the ward (`Delivery.status === 'in-labor'`). Their chart rows must
 * not cross the research boundary until the birth is recorded (in-labour records emit nothing).
 */
function openLaborEncounterIds(deliveries: readonly Delivery[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const d of deliveries) {
    if (d.status === 'in-labor' && d.encounterId) ids.add(d.encounterId)
  }
  return ids
}

/** {@link exportableEncounters} minus encounters tied to an open labour. */
export function exportableEncountersForResearch(
  encounters: Encounter[],
  deliveries: readonly Delivery[],
): Encounter[] {
  const open = openLaborEncounterIds(deliveries)
  return exportableEncounters(encounters).filter((e) => !open.has(e.id))
}

/** {@link exportableClinicalObservations} minus rows on an open-labour encounter (partogram, etc.). */
export function exportableClinicalObservationsForResearch(
  observations: Observation[],
  deliveries: readonly Delivery[],
): Observation[] {
  const open = openLaborEncounterIds(deliveries)
  return exportableClinicalObservations(observations).filter(
    (o) => !o.encounterId || !open.has(o.encounterId),
  )
}

/**
 * A patient's exportable coded diagnoses: each local answer code, with the ICD-10 code the
 * operator's coding pack attaches to it when there is one.
 */
export function codedDiagnoses(observations: Observation[]): ResearchDiagnosis[] {
  return exportableDiagnosisObservations(observations).map((o) => {
    const code = o.value as string
    const icd10 = diagnosisIcd10(o.conceptCode, code)
    return icd10 ? { code, icd10 } : { code }
  })
}

/**
 * Exportable coded DIAGNOSIS observations: final non-superseded version, dated, excluding error.
 * SSOT for cohort, FHIR, OMOP, and research export. Covers every `isDiagnosis` concept (obstetric,
 * general…) — never a hard-coded concept code.
 */
export function exportableDiagnosisObservations(observations: Observation[]): Observation[] {
  const supersededIds = new Set(observations.filter((o) => o.supersedes).map((o) => o.supersedes!))
  return observations.filter(
    (o) =>
      isDiagnosisConcept(o.conceptCode) &&
      o.status !== 'entered-in-error' &&
      typeof o.value === 'string' &&
      o.effectiveDateTime &&
      !supersededIds.has(o.id),
  )
}

/** Pregnancy status reduced to a stable analysis token: ongoing > past > none. */
export function reducePregnancyStatus(pregnancies: Pregnancy[]): string {
  if (pregnancies.some((p) => p.status === 'ongoing')) return 'ongoing'
  return pregnancies.length > 0 ? 'past' : 'none'
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  return map
}
