/**
 * OMOP CDM 5.4 row types produced by export — Data/Research module (OMOP boundary).
 *
 * OMOP is a BOUNDARY format, never storage: the internal model (Dexie, offline-first) remains
 * source of truth, and these rows are built at export time by PURE builders (`build.ts`), like the
 * FHIR module. Types match the official DDL (`example/CommonDataModel/inst/ddl/5.4/postgresql`): a
 * DDL `NOT NULL` field is non-nullable here; a `NULL` field is `| null` (never `undefined` — OMOP CSV
 * treats empty = NULL).
 *
 * This container grows as new domains are added (condition_occurrence, visit_occurrence,
 * measurement, observation…).
 */

/** Names of produced OMOP CDM 5.4 tables (extended at each step). */
export const CDM_TABLE = {
  cdmSource: 'cdm_source',
  person: 'person',
  observationPeriod: 'observation_period',
  visitOccurrence: 'visit_occurrence',
  conditionOccurrence: 'condition_occurrence',
  measurement: 'measurement',
  /** Table OMOP `observation` (domaine Observation) — distincte de `observation_period`. */
  clinicalObservation: 'observation',
  drugExposure: 'drug_exposure',
  /** Performed acts, sourced from the `Procedure` entity. */
  procedureOccurrence: 'procedure_occurrence',
} as const
export type CdmTableName = (typeof CDM_TABLE)[keyof typeof CDM_TABLE]

/** `person` row (CDM 5.4). Real identity never appears: `person_source_value` = pseudonym. */
export interface OmopPerson {
  person_id: number
  gender_concept_id: number
  year_of_birth: number
  month_of_birth: number | null
  day_of_birth: number | null
  birth_datetime: string | null
  race_concept_id: number
  ethnicity_concept_id: number
  location_id: number | null
  provider_id: number | null
  care_site_id: number | null
  person_source_value: string | null
  gender_source_value: string | null
  gender_source_concept_id: number | null
  race_source_value: string | null
  race_source_concept_id: number | null
  ethnicity_source_value: string | null
  ethnicity_source_concept_id: number | null
}

/** `observation_period` row (CDM 5.4) — time window covered by a person's data. */
export interface OmopObservationPeriod {
  observation_period_id: number
  person_id: number
  observation_period_start_date: string // 'YYYY-MM-DD'
  observation_period_end_date: string // 'YYYY-MM-DD'
  period_type_concept_id: number
}

/** `cdm_source` row (CDM 5.4) — warehouse provenance metadata (single row in practice). */
export interface OmopCdmSource {
  cdm_source_name: string
  cdm_source_abbreviation: string
  cdm_holder: string
  source_description: string | null
  source_documentation_reference: string | null
  cdm_etl_reference: string | null
  source_release_date: string // 'YYYY-MM-DD'
  cdm_release_date: string // 'YYYY-MM-DD'
  cdm_version: string | null
  cdm_version_concept_id: number
  vocabulary_version: string
}

/** `visit_occurrence` row (CDM 5.4) — encounter / stay (internal Encounter). */
export interface OmopVisitOccurrence {
  visit_occurrence_id: number
  person_id: number
  visit_concept_id: number
  visit_start_date: string
  visit_start_datetime: string | null
  visit_end_date: string | null
  visit_end_datetime: string | null
  visit_type_concept_id: number
  provider_id: number | null
  care_site_id: number | null
  visit_source_value: string | null
  visit_source_concept_id: number | null
  admitted_from_concept_id: number | null
  admitted_from_source_value: string | null
  discharged_to_concept_id: number | null
  discharged_to_source_value: string | null
  preceding_visit_occurrence_id: number | null
  parent_visit_occurrence_id: number | null
}

/**
 * `condition_occurrence` row (CDM 5.4) — coded diagnosis (ICD-10 or `DX|` local code in source,
 * concept resolved at warehouse).
 */
export interface OmopConditionOccurrence {
  condition_occurrence_id: number
  person_id: number
  condition_concept_id: number
  condition_start_date: string // 'YYYY-MM-DD'
  condition_start_datetime: string | null
  condition_end_date: string | null
  condition_end_datetime: string | null
  condition_type_concept_id: number
  condition_status_concept_id: number | null
  stop_reason: string | null
  provider_id: number | null
  visit_occurrence_id: number | null
  visit_detail_id: number | null
  condition_source_value: string | null
  condition_source_concept_id: number | null
  condition_status_source_value: string | null
  condition_status_source_concept_id: number | null
}

/** `measurement` row (CDM 5.4) — numeric measure (vitals, lab…). */
export interface OmopMeasurement {
  measurement_id: number
  person_id: number
  measurement_concept_id: number
  measurement_date: string
  measurement_datetime: string | null
  measurement_time: string | null
  measurement_type_concept_id: number
  operator_concept_id: number | null
  value_as_number: number | null
  value_as_concept_id: number | null
  unit_concept_id: number | null
  range_low: number | null
  range_high: number | null
  provider_id: number | null
  visit_occurrence_id: number | null
  visit_detail_id: number | null
  measurement_source_value: string | null
  measurement_source_concept_id: number | null
  unit_source_value: string | null
  unit_source_concept_id: number | null
  value_source_value: string | null
  value_source_concept_id: number | null
  measurement_event_id: number | null
  meas_event_field_concept_id: number | null
}

/** OMOP `observation` row (CDM 5.4) — coded / text / boolean fact. */
export interface OmopCdmObservation {
  observation_id: number
  person_id: number
  observation_concept_id: number
  observation_date: string
  observation_datetime: string | null
  observation_type_concept_id: number
  value_as_number: number | null
  value_as_string: string | null
  value_as_concept_id: number | null
  qualifier_concept_id: number | null
  unit_concept_id: number | null
  provider_id: number | null
  visit_occurrence_id: number | null
  visit_detail_id: number | null
  observation_source_value: string | null
  observation_source_concept_id: number | null
  unit_source_value: string | null
  unit_source_concept_id: number | null
  value_source_value: string | null
  value_source_concept_id: number | null
  observation_event_id: number | null
  obs_event_field_concept_id: number | null
}

/** A complete CDM export: one entry per produced table (grows with each module step). */
/**
 * `drug_exposure` row (CDM 5.4) — one PRESCRIBED medication (one prescription line).
 *
 * `sig` (plain-text dosing) stays INTENTIONALLY null: free text entered by the prescriber, therefore
 * potential PHI like any clinical narrative (§5). Only structured data is exported: source code,
 * route, quantity, duration.
 */
export interface OmopDrugExposure {
  drug_exposure_id: number
  person_id: number
  drug_concept_id: number
  drug_exposure_start_date: string // 'YYYY-MM-DD'
  drug_exposure_start_datetime: string | null
  /** REQUIRED in 5.4 — imputed to start date when duration is missing (cf. build). */
  drug_exposure_end_date: string
  drug_exposure_end_datetime: string | null
  verbatim_end_date: string | null
  drug_type_concept_id: number
  stop_reason: string | null
  refills: number | null
  quantity: number | null
  days_supply: number | null
  sig: string | null
  route_concept_id: number | null
  lot_number: string | null
  provider_id: number | null
  visit_occurrence_id: number | null
  visit_detail_id: number | null
  drug_source_value: string | null
  drug_source_concept_id: number | null
  route_source_value: string | null
  dose_unit_source_value: string | null
}

/** `procedure_occurrence` row (CDM 5.4) — one PERFORMED act. */
export interface OmopProcedureOccurrence {
  procedure_occurrence_id: number
  person_id: number
  procedure_concept_id: number
  procedure_date: string // 'YYYY-MM-DD'
  procedure_datetime: string | null
  procedure_end_date: string | null
  procedure_end_datetime: string | null
  procedure_type_concept_id: number
  modifier_concept_id: number | null
  quantity: number | null
  provider_id: number | null
  visit_occurrence_id: number | null
  visit_detail_id: number | null
  procedure_source_value: string | null
  procedure_source_concept_id: number | null
  modifier_source_value: string | null
}

export interface CdmExport {
  cdm_source: OmopCdmSource[]
  person: OmopPerson[]
  observation_period: OmopObservationPeriod[]
  visit_occurrence: OmopVisitOccurrence[]
  condition_occurrence: OmopConditionOccurrence[]
  measurement: OmopMeasurement[]
  observation: OmopCdmObservation[]
  drug_exposure: OmopDrugExposure[]
  procedure_occurrence: OmopProcedureOccurrence[]
}
