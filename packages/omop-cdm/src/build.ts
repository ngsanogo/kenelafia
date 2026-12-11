import type {
  CdmExport,
  OmopCdmSource,
  OmopCdmObservation,
  OmopConditionOccurrence,
  OmopDrugExposure,
  OmopProcedureOccurrence,
  OmopMeasurement,
  OmopObservationPeriod,
  OmopPerson,
  OmopVisitOccurrence,
} from './cdm.js'
import {
  CDM_VERSION,
  DEFAULT_CDM_VERSION_CONCEPT_ID,
  GENDER_CONCEPT_ID,
  NO_MATCHING_CONCEPT,
  TYPE_CONCEPT,
  VISIT_CONCEPT_ID,
} from './vocabulary.js'

/** Closed gender vocabulary shared with the care model (structural, not a domain import). */
export type OmopGender = 'male' | 'female' | 'other' | 'unknown'

/**
 * Route of administration source value. Kept as `string` so this package does not import
 * the care-model union — callers pass their closed vocabulary; CDM truncates to varchar(50).
 */
export type OmopMedicationRoute = string

type OmopClinicalDomain = 'measurement' | 'observation'

/**
 * One clinical fact projected into measurement or observation.
 * Defined here (not in the web clinical registry) so the CDM package stays app-agnostic.
 */
export interface OmopClinicalFactInput {
  /** Source id (internal Observation) — traceability and deterministic sort. */
  sourceId: string
  startDate: string
  conceptCode: string
  domain: OmopClinicalDomain
  valueAsNumber: number | null
  valueAsString: string | null
  unitSource: string | null
  /** Candidate LOINC or local concept code in `*_source_value`. */
  sourceCode: string
  encounterId?: string
}

/**
 * PURE builders for OMOP CDM 5.4 "backbone" (person + observation_period + cdm_source) — Data/Research
 * module. No I/O, no implicit clock: all dates come from inputs / metadata (deterministic and
 * testable, like `domain/birthDate`).
 *
 * ABSOLUTE RULE (from cohort export): input is ALREADY non-identifying — pseudonym replaced identity
 * upstream. This module never sees name, phone, village, NINA.
 *
 * DE-IDENTIFICATION (default policy): dates are quasi-identifiers. In
 * `deidentified` mode we publish only birth YEAR (never day/month) and SHIFT event dates by a SECRET,
 * stable per-patient offset (`shiftDays`, supplied by caller, derived from a NON-published key — cf.
 * `keyvault.deriveEventDateShiftDays`). Two effects: intervals and order stay correct (useful for
 * research) AND shift is IRREVERSIBLE for export recipients (no key → cannot recompute offset from
 * pseudonym). Caller shifts INTO THE PAST (`shiftDays ≤ 0`): exact date never survives and no date
 * goes to the future. `real` mode (exact dates, re-identifiable dataset) exists for a GOVERNED
 * warehouse and is not exposed on export path until legal review.
 */

export type DatePolicy = 'real' | 'deidentified'

/**
 * Exportable coded diagnosis. The source value is the ICD-10 code when the caller has one to
 * disclose (the operator's coding pack, past the disclosure barrier), the local answer code
 * otherwise; the standard concept is resolved at the warehouse either way.
 */
export interface OmopConditionInput {
  /** Clinical date 'YYYY-MM-DD'. */
  startDate: string
  /** Candidate ICD-10 code (standard annotation), only when supplied and disclosed. */
  icd10?: string
  /** Local answer code — the diagnosis's identity (traceability to the internal value set). */
  localCode: string
  /** Source encounter to attach `visit_occurrence_id` (internal UUID, non-identifying). */
  encounterId?: string
}

/**
 * Exportable prescription line (`MedicationLine` → `drug_exposure`).
 *
 * Cleartext POSOLOGY (`dosage`, `frequency`, `instructions`) is omitted: free text entered by prescriber,
 * therefore potential PHI (§5) — same rule as any other narrative. Only product identity and quantities exit.
 */
export interface OmopDrugInput {
  /** Prescription / administration date 'YYYY-MM-DD'. */
  startDate: string
  /** Prescribed duration in days, if set → end bound and `days_supply`. */
  durationDays?: number
  /** Product source code: the namespaced local catalogue code (`DRUG|…`, `VACCINE|…`). */
  sourceCode: string
  /** Route of administration (internal closed vocabulary). */
  route?: OmopMedicationRoute
  /** Prescribed quantity / dose rank. */
  quantity?: number
  /** Manufacturer lot (vaccines) — recall key; never free-text narrative. */
  lotNumber?: string
  /** Source encounter to attach `visit_occurrence_id`. */
  encounterId?: string
  /** Stable source identity — deterministic sort and de-duplication. */
  sourceId: string
}

/** Exportable visit (internal Encounter → `visit_occurrence`). Every visit is outpatient. */
export interface OmopVisitInput {
  /**
   * INTERNAL JOIN key, never exported as such. Conditions, measurements and drugs find their visit
   * again through this identifier (`encounterToVisitId`): pseudonymizing it here would break the
   * link, since they carry the real identifier. What LEAVES is `sourceValue`.
   */
  encounterId: string
  /**
   * Value published in `visit_source_value`. A pseudonym in a de-identified export — the encounter
   * UUID is a direct join key back to the source database. Falls back to `encounterId`.
   */
  sourceValue?: string
  startDate: string
  endDate?: string
}

/** Per-patient input — already NON-IDENTIFYING. `eventDates` feeds observation period. */
export interface OmopSubjectInput {
  /** Stable pseudonym (PSN-…) — only patient key that exits (cf. keyvault `pseudonymize`). */
  pseudonym: string
  gender: OmopGender
  /** Canonical birth date 'YYYY-MM-DD' (always present; only YEAR exits in de-identified mode). */
  birthDate: string
  /** 'YYYY-MM-DD' dates of all dated patient events (observations, pregnancy milestones…). */
  eventDates: string[]
  /**
   * SECRET shift of event dates (days, `≤ 0` = into the past) applied in de-identified mode. Derived
   * from a NON-published key (`keyvault.deriveEventDateShiftDays`), therefore NOT recomputable from
   * the export → irreversible shift. `0` = no shift (`real` mode).
   */
  shiftDays: number
  /** Coded diagnoses to project into `condition_occurrence`. */
  conditions?: OmopConditionInput[]
  /** Encounters / stays → `visit_occurrence`. */
  visits?: OmopVisitInput[]
  /** Clinical facts (measures + coded observations). */
  facts?: OmopClinicalFactInput[]
  /** Prescribed medications → `drug_exposure`. */
  drugs?: OmopDrugInput[]
  /** Performed acts → `procedure_occurrence`. */
  procedures?: OmopProcedureInput[]
}

/** Provenance metadata (`cdm_source`). Dates injected by caller (pure builders). */
export interface CdmSourceMeta {
  sourceName?: string
  sourceAbbreviation?: string
  holder?: string
  sourceDescription?: string
  etlReference?: string
  /** Source data extraction date ('YYYY-MM-DD'). */
  sourceReleaseDate: string
  /** CDM production date ('YYYY-MM-DD'). */
  cdmReleaseDate: string
  /** OMOP vocabulary version used for standard mapping (resolved at warehouse). */
  vocabularyVersion?: string
  /** `cdm_version_concept_id` if deployer knows it (else 0, resolved at warehouse). */
  cdmVersionConceptId?: number
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Shifts an event date per policy (reused by observation_period and conditions). */
function projectEventDate(iso: string, shiftDays: number, policy: DatePolicy): string {
  const day = iso.slice(0, 10)
  if (policy === 'deidentified' && shiftDays !== 0) return shiftDate(day, shiftDays)
  return day
}

/** Shifts a 'YYYY-MM-DD' date by `days` days (UTC arithmetic, no timezone drift). */
function shiftDate(iso: string, days: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d) + days * 86_400_000)
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`
}

function isYmd(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s.slice(0, 10))
}

/** [min, max] window of valid event dates, shifted by the same SECRET offset if de-identified. */
function eventSpan(
  eventDates: string[],
  shiftDays: number,
  policy: DatePolicy,
): { start: string; end: string } | null {
  const days = eventDates.map((d) => d.slice(0, 10)).filter(isYmd)
  if (days.length === 0) return null
  let start = days[0]
  let end = days[0]
  for (const d of days) {
    if (d < start) start = d
    if (d > end) end = d
  }
  if (policy === 'deidentified' && shiftDays !== 0) {
    start = shiftDate(start, shiftDays) // SAME offset for start and end → interval preserved
    end = shiftDate(end, shiftDays)
  }
  return { start, end }
}

function genderConceptId(gender: OmopGender): number {
  if (gender === 'male') return GENDER_CONCEPT_ID.male
  if (gender === 'female') return GENDER_CONCEPT_ID.female
  return NO_MATCHING_CONCEPT
}

/**
 * Builds a `person` row. De-identified: birth YEAR only (month/day/datetime null). Year is NOT shifted
 * (already coarse); event dates are — age at event stays approximate within ±1 year, assumed
 * de-identification tradeoff.
 */
export function buildPerson(
  subject: OmopSubjectInput,
  personId: number,
  policy: DatePolicy,
): OmopPerson {
  const [year, month, day] = subject.birthDate.slice(0, 10).split('-').map(Number)
  const real = policy === 'real'
  return {
    person_id: personId,
    gender_concept_id: genderConceptId(subject.gender),
    year_of_birth: year,
    month_of_birth: real ? month : null,
    day_of_birth: real ? day : null,
    birth_datetime: real ? `${subject.birthDate.slice(0, 10)} 00:00:00` : null,
    // Race/ethnicity origin: not collected (OMOP Race/Ethnicity vocabulary is US-centric and
    // irrelevant here) → 0 "No matching concept", as OMOP spec recommends.
    race_concept_id: NO_MATCHING_CONCEPT,
    ethnicity_concept_id: NO_MATCHING_CONCEPT,
    location_id: null,
    provider_id: null,
    care_site_id: null,
    person_source_value: subject.pseudonym, // pseudonym, NEVER real identity
    gender_source_value: subject.gender,
    gender_source_concept_id: null,
    race_source_value: null,
    race_source_concept_id: null,
    ethnicity_source_value: null,
    ethnicity_source_concept_id: null,
  }
}

/** Builds observation period (event window), or `null` if no dated events. */
export function buildObservationPeriod(
  subject: OmopSubjectInput,
  personId: number,
  observationPeriodId: number,
  policy: DatePolicy,
): OmopObservationPeriod | null {
  const span = eventSpan(subject.eventDates, subject.shiftDays, policy)
  if (!span) return null
  return {
    observation_period_id: observationPeriodId,
    person_id: personId,
    observation_period_start_date: span.start,
    observation_period_end_date: span.end,
    period_type_concept_id: TYPE_CONCEPT.ehr,
  }
}

export function buildVisitOccurrence(
  personId: number,
  visitOccurrenceId: number,
  visit: OmopVisitInput,
  shiftDays: number,
  policy: DatePolicy,
): OmopVisitOccurrence {
  const startDate = projectEventDate(visit.startDate, shiftDays, policy)
  // CDM 5.4 requires visit_end_date. In-progress visit (no end date) → ETL convention: end = start.
  const endDate = visit.endDate ? projectEventDate(visit.endDate, shiftDays, policy) : startDate
  return {
    visit_occurrence_id: visitOccurrenceId,
    person_id: personId,
    visit_concept_id: VISIT_CONCEPT_ID.outpatient,
    visit_start_date: startDate,
    visit_start_datetime: null,
    visit_end_date: endDate,
    visit_end_datetime: null,
    visit_type_concept_id: TYPE_CONCEPT.ehr,
    provider_id: null,
    care_site_id: null,
    visit_source_value: (visit.sourceValue ?? visit.encounterId).slice(0, 50),
    visit_source_concept_id: null,
    admitted_from_concept_id: null,
    admitted_from_source_value: null,
    discharged_to_concept_id: null,
    discharged_to_source_value: null,
    preceding_visit_occurrence_id: null,
    parent_visit_occurrence_id: null,
  }
}

/**
 * The code a condition row is filed under: its ICD-10 code, or else its local answer code behind the
 * `DX|` sentinel, so a warehouse can never read a local code as an ICD-10 one that happens to share
 * its spelling (the same convention as `DRUG|`, `ALLERGY|`…).
 */
function conditionSourceValue(condition: OmopConditionInput): string {
  return condition.icd10 ?? `DX|${condition.localCode}`
}

export function buildConditionOccurrence(
  personId: number,
  conditionOccurrenceId: number,
  condition: OmopConditionInput,
  shiftDays: number,
  policy: DatePolicy,
  visitOccurrenceId?: number | null,
): OmopConditionOccurrence {
  const startDate = projectEventDate(condition.startDate, shiftDays, policy)
  return {
    condition_occurrence_id: conditionOccurrenceId,
    person_id: personId,
    condition_concept_id: NO_MATCHING_CONCEPT,
    condition_start_date: startDate,
    condition_start_datetime: null,
    condition_end_date: null,
    condition_end_datetime: null,
    condition_type_concept_id: TYPE_CONCEPT.ehrDiagnosis,
    condition_status_concept_id: null,
    stop_reason: null,
    provider_id: null,
    visit_occurrence_id: visitOccurrenceId ?? null,
    visit_detail_id: null,
    condition_source_value: conditionSourceValue(condition).slice(0, 50),
    condition_source_concept_id: null,
    condition_status_source_value: condition.localCode.slice(0, 50),
    condition_status_source_concept_id: null,
  }
}

/**
 * Exportable performed act (`Procedure` → `procedure_occurrence`).
 *
 * `label`, `outcome` and `notes` are deliberately NOT here: the first is redundant with the code,
 * the last two are free text entered by a clinician and therefore potential PHI (§5) — the same
 * rule that keeps posology out of `drug_exposure`. Only the act's identity, its family and its date
 * leave.
 */
export interface OmopProcedureInput {
  /** Act date 'YYYY-MM-DD'. */
  startDate: string
  /** Local catalogue code (`ACT-…`) — traceability to the internal nomenclature. */
  localCode: string
  /** Activity family, carried as the modifier source value (nursing, obstetric, surgery…). */
  category: string
  /** Source encounter to attach `visit_occurrence_id` (internal UUID, non-identifying). */
  encounterId?: string
}

/**
 * One performed act → `procedure_occurrence`.
 *
 * `procedure_concept_id` is `NO_MATCHING_CONCEPT` BY DESIGN, exactly like `condition_concept_id`:
 * mapping a local code to an OMOP standard concept is the warehouse's job, done against a real
 * vocabulary, never guessed here (`vocabulary.ts`). The local code exits intact in
 * `procedure_source_value` so the mapping remains possible downstream.
 */
function buildProcedureOccurrence(
  personId: number,
  procedureOccurrenceId: number,
  procedure: OmopProcedureInput,
  shiftDays: number,
  policy: DatePolicy,
  visitOccurrenceId?: number | null,
): OmopProcedureOccurrence {
  return {
    procedure_occurrence_id: procedureOccurrenceId,
    person_id: personId,
    procedure_concept_id: NO_MATCHING_CONCEPT,
    procedure_date: projectEventDate(procedure.startDate, shiftDays, policy),
    procedure_datetime: null,
    procedure_end_date: null,
    procedure_end_datetime: null,
    procedure_type_concept_id: TYPE_CONCEPT.ehrProcedure,
    modifier_concept_id: null,
    quantity: null,
    provider_id: null,
    visit_occurrence_id: visitOccurrenceId ?? null,
    visit_detail_id: null,
    procedure_source_value: procedure.localCode.slice(0, 50),
    procedure_source_concept_id: null,
    modifier_source_value: procedure.category.slice(0, 50),
  }
}

/**
 * One prescription line → `drug_exposure`.
 *
 * `drug_exposure_end_date` is REQUIRED by CDM 5.4 while a prescription may carry no duration. We then
 * IMPUTE start date (one-day exposure), exactly like `visit_end_date` for an in-progress visit:
 * explicit imputation beats a non-conformant export, and missing duration stays visible
 * in `days_supply` left null.
 */
/**
 * `route_source_value` is the local route code (`oral`, `iv`, …). Bounded to 50 characters like
 * every other source value. SNOMED CT ids are not written here. `route_concept_id`
 * stays null — standard concept resolution, if a warehouse holds a vocabulary licence, happens
 * at load time from that vocabulary, not from codes we ship.
 */
function routeSourceValue(route: OmopMedicationRoute): string {
  return route.slice(0, 50)
}

function buildDrugExposure(
  personId: number,
  drugExposureId: number,
  drug: OmopDrugInput,
  shiftDays: number,
  policy: DatePolicy,
  visitOccurrenceId?: number | null,
): OmopDrugExposure {
  const startDate = projectEventDate(drug.startDate, shiftDays, policy)
  const days = drug.durationDays != null && drug.durationDays > 0 ? drug.durationDays : null
  // An N-day exposure starting day J ends day J+N-1 (inclusive bounds). Computed on
  // the ALREADY shifted date: shift is a translation, so duration is preserved.
  const endDate = days ? shiftDate(startDate, days - 1) : startDate
  return {
    drug_exposure_id: drugExposureId,
    person_id: personId,
    drug_concept_id: NO_MATCHING_CONCEPT,
    drug_exposure_start_date: startDate,
    drug_exposure_start_datetime: null,
    drug_exposure_end_date: endDate,
    drug_exposure_end_datetime: null,
    verbatim_end_date: null,
    drug_type_concept_id: TYPE_CONCEPT.ehr,
    stop_reason: null,
    refills: null,
    quantity: drug.quantity ?? null,
    days_supply: days,
    // §5: plain-text dosing NEVER crosses the research boundary.
    sig: null,
    route_concept_id: null,
    lot_number: drug.lotNumber ? drug.lotNumber.slice(0, 50) : null,
    provider_id: null,
    visit_occurrence_id: visitOccurrenceId ?? null,
    visit_detail_id: null,
    drug_source_value: drug.sourceCode.slice(0, 50),
    drug_source_concept_id: null,
    // Local route code only. `route_concept_id` stays null: a warehouse that holds its own
    // vocabulary licence resolves the standard concept at load time.
    route_source_value: drug.route ? routeSourceValue(drug.route) : null,
    dose_unit_source_value: null,
  }
}

export function buildMeasurement(
  personId: number,
  measurementId: number,
  fact: OmopClinicalFactInput,
  shiftDays: number,
  policy: DatePolicy,
  visitOccurrenceId?: number | null,
): OmopMeasurement {
  return {
    measurement_id: measurementId,
    person_id: personId,
    measurement_concept_id: NO_MATCHING_CONCEPT,
    measurement_date: projectEventDate(fact.startDate, shiftDays, policy),
    measurement_datetime: null,
    measurement_time: null,
    measurement_type_concept_id: TYPE_CONCEPT.ehr,
    operator_concept_id: null,
    value_as_number: fact.valueAsNumber,
    value_as_concept_id: null,
    unit_concept_id: null,
    range_low: null,
    range_high: null,
    provider_id: null,
    visit_occurrence_id: visitOccurrenceId ?? null,
    visit_detail_id: null,
    measurement_source_value: fact.sourceCode.slice(0, 50),
    measurement_source_concept_id: null,
    unit_source_value: fact.unitSource?.slice(0, 50) ?? null,
    unit_source_concept_id: null,
    value_source_value: fact.valueAsNumber != null ? String(fact.valueAsNumber).slice(0, 50) : null,
    value_source_concept_id: null,
    measurement_event_id: null,
    meas_event_field_concept_id: null,
  }
}

export function buildCdmObservation(
  personId: number,
  observationId: number,
  fact: OmopClinicalFactInput,
  shiftDays: number,
  policy: DatePolicy,
  visitOccurrenceId?: number | null,
): OmopCdmObservation {
  return {
    observation_id: observationId,
    person_id: personId,
    observation_concept_id: NO_MATCHING_CONCEPT,
    observation_date: projectEventDate(fact.startDate, shiftDays, policy),
    observation_datetime: null,
    observation_type_concept_id: TYPE_CONCEPT.ehr,
    // Pass the numeric value through, mirroring buildMeasurement. The obstetric counts
    // (gravida/para/abortions/…) are the ONLY observation-domain facts carrying a number
    // (projectPregnancyFacts.pushNumber) — hardcoding null here would silently drop every one,
    // leaving the "pregnancy outcome by parity" cohort with a concept but no value.
    value_as_number: fact.valueAsNumber,
    value_as_string: fact.valueAsString?.slice(0, 60) ?? null,
    value_as_concept_id: null,
    qualifier_concept_id: null,
    unit_concept_id: null,
    provider_id: null,
    visit_occurrence_id: visitOccurrenceId ?? null,
    visit_detail_id: null,
    observation_source_value: fact.sourceCode.slice(0, 50),
    observation_source_concept_id: null,
    unit_source_value: null,
    unit_source_concept_id: null,
    value_source_value:
      fact.valueAsNumber != null
        ? String(fact.valueAsNumber).slice(0, 50)
        : (fact.valueAsString?.slice(0, 50) ?? null),
    value_source_concept_id: null,
    observation_event_id: null,
    obs_event_field_concept_id: null,
  }
}

/**
 * Builds the single `cdm_source` row (provenance metadata).
 *
 * The DEFAULTS are locale-neutral English: the OMOP CDM is an INTERNATIONAL research-warehouse
 * standard consumed by researchers, not the French product UI — its metadata is not UI locale content.
 * Every value here is overridable via `meta` at export time, so a deployment can localize or brand it.
 */
function buildCdmSource(meta: CdmSourceMeta): OmopCdmSource {
  return {
    cdm_source_name: meta.sourceName ?? 'Kéné Lafia EHR',
    cdm_source_abbreviation: (meta.sourceAbbreviation ?? 'KENELAFIA').slice(0, 25),
    cdm_holder: meta.holder ?? 'Kéné Lafia',
    source_description:
      meta.sourceDescription ??
      'Pseudonymised OMOP CDM export from the Kéné Lafia EHR (birth year only, shifted dates).',
    source_documentation_reference: null,
    cdm_etl_reference: meta.etlReference ?? 'src/omop (Kéné Lafia)',
    source_release_date: meta.sourceReleaseDate,
    cdm_release_date: meta.cdmReleaseDate,
    cdm_version: CDM_VERSION,
    cdm_version_concept_id: meta.cdmVersionConceptId ?? DEFAULT_CDM_VERSION_CONCEPT_ID,
    vocabulary_version: (meta.vocabularyVersion ?? 'unresolved').slice(0, 20),
  }
}

/**
 * Assembles a complete CDM export. `person_id` values are assigned sequentially in SORTED pseudonym
 * order → same input ⇒ same identifiers (reproducible, testable). These integers only make sense
 * within this CDM instance (surrogates); real identity stays out of scope.
 */
export function buildCdmExport(
  subjects: OmopSubjectInput[],
  meta: CdmSourceMeta,
  policy: DatePolicy = 'deidentified',
): CdmExport {
  const sorted = [...subjects].sort((a, b) =>
    a.pseudonym < b.pseudonym ? -1 : a.pseudonym > b.pseudonym ? 1 : 0,
  )
  const person: OmopPerson[] = []
  const observation_period: OmopObservationPeriod[] = []
  const visit_occurrence: OmopVisitOccurrence[] = []
  const condition_occurrence: OmopConditionOccurrence[] = []
  const measurement: OmopMeasurement[] = []
  const observation: OmopCdmObservation[] = []
  const drug_exposure: OmopDrugExposure[] = []
  const procedure_occurrence: OmopProcedureOccurrence[] = []
  const encounterToVisitId = new Map<string, number>()
  let opSeq = 0
  let visitSeq = 0
  let condSeq = 0
  let measSeq = 0
  let obsSeq = 0
  let drugSeq = 0
  let procSeq = 0
  sorted.forEach((subject, i) => {
    const personId = i + 1
    person.push(buildPerson(subject, personId, policy))
    const period = buildObservationPeriod(subject, personId, opSeq + 1, policy)
    if (period) {
      opSeq += 1
      observation_period.push(period)
    }
    const visits = [...(subject.visits ?? [])].sort((a, b) =>
      a.startDate < b.startDate
        ? -1
        : a.startDate > b.startDate
          ? 1
          : a.encounterId < b.encounterId
            ? -1
            : a.encounterId > b.encounterId
              ? 1
              : 0,
    )
    for (const v of visits) {
      visitSeq += 1
      encounterToVisitId.set(v.encounterId, visitSeq)
      visit_occurrence.push(buildVisitOccurrence(personId, visitSeq, v, subject.shiftDays, policy))
    }
    const facts = [...(subject.facts ?? [])].sort((a, b) =>
      a.startDate < b.startDate
        ? -1
        : a.startDate > b.startDate
          ? 1
          : a.conceptCode < b.conceptCode
            ? -1
            : a.conceptCode > b.conceptCode
              ? 1
              : a.sourceId < b.sourceId
                ? -1
                : a.sourceId > b.sourceId
                  ? 1
                  : 0,
    )
    for (const f of facts) {
      const visitId = f.encounterId ? encounterToVisitId.get(f.encounterId) : undefined
      if (f.domain === 'measurement') {
        measSeq += 1
        measurement.push(buildMeasurement(personId, measSeq, f, subject.shiftDays, policy, visitId))
      } else {
        obsSeq += 1
        observation.push(buildCdmObservation(personId, obsSeq, f, subject.shiftDays, policy, visitId))
      }
    }
    const conditions = [...(subject.conditions ?? [])].sort((a, b) =>
      a.startDate < b.startDate
        ? -1
        : a.startDate > b.startDate
          ? 1
          : conditionSourceValue(a) < conditionSourceValue(b)
            ? -1
            : conditionSourceValue(a) > conditionSourceValue(b)
              ? 1
              : a.localCode < b.localCode
                ? -1
                : a.localCode > b.localCode
                  ? 1
                  : 0,
    )
    for (const c of conditions) {
      condSeq += 1
      const visitId = c.encounterId ? encounterToVisitId.get(c.encounterId) : undefined
      condition_occurrence.push(
        buildConditionOccurrence(personId, condSeq, c, subject.shiftDays, policy, visitId),
      )
    }
    const drugs = [...(subject.drugs ?? [])].sort((a, b) =>
      a.startDate < b.startDate
        ? -1
        : a.startDate > b.startDate
          ? 1
          : a.sourceId < b.sourceId
            ? -1
            : a.sourceId > b.sourceId
              ? 1
              : 0,
    )
    for (const d of drugs) {
      drugSeq += 1
      const visitId = d.encounterId ? encounterToVisitId.get(d.encounterId) : undefined
      drug_exposure.push(buildDrugExposure(personId, drugSeq, d, subject.shiftDays, policy, visitId))
    }
    // Same total ordering discipline as the other domains: an export must be byte-reproducible, so
    // ties are broken all the way down to the source code rather than left to input order.
    const procedures = [...(subject.procedures ?? [])].sort((a, b) =>
      a.startDate < b.startDate
        ? -1
        : a.startDate > b.startDate
          ? 1
          : a.localCode < b.localCode
            ? -1
            : a.localCode > b.localCode
              ? 1
              : 0,
    )
    for (const p of procedures) {
      procSeq += 1
      const visitId = p.encounterId ? encounterToVisitId.get(p.encounterId) : undefined
      procedure_occurrence.push(
        buildProcedureOccurrence(personId, procSeq, p, subject.shiftDays, policy, visitId),
      )
    }
  })
  return {
    cdm_source: [buildCdmSource(meta)],
    person,
    observation_period,
    visit_occurrence,
    condition_occurrence,
    measurement,
    observation,
    drug_exposure,
    procedure_occurrence,
  }
}
