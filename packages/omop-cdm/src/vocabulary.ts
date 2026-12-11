/**
 * Standard OMOP concepts the CDM export depends on — Data/Research module (OMOP boundary).
 *
 * OMOP identifies EVERYTHING by integer `concept_id` from the official vocabulary (Athena, several
 * GB). We do NOT embed it in the offline PWA: export produces `*_source_value` columns (codes as
 * entered) and mapping to STANDARD concepts (SNOMED, RxNorm, LOINC) happens at WAREHOUSE LOAD,
 * server-side. Here we only freeze UNIVERSAL stable concepts strictly needed for "backbone"
 * tables (person, observation_period, cdm_source).
 *
 * Discipline: `0` = "No matching concept", standard OMOP sentinel ALWAYS valid for an unresolved
 * concept_id — we never guess a concept id we do not know.
 */

/** "No matching concept" — standard OMOP value for unknown/unresolved concept_id. */
export const NO_MATCHING_CONCEPT = 0

/**
 * Administrative gender → standard OMOP `gender_concept_id`. 8507/8532 are historical stable Gender
 * vocabulary concepts; any other case (`other`/`unknown`) → 0 (raw gender stays in
 * `gender_source_value`).
 */
export const GENDER_CONCEPT_ID = {
  male: 8507,
  female: 8532,
} as const

/**
 * "EHR" Type Concept (*Type Concept* domain) — "electronic health record" origin. Used as
 * `*_type_concept_id` (here `period_type_concept_id`): says HOW the record was obtained.
 */
export const TYPE_CONCEPT = {
  ehr: 32817,
  /** Diagnosis from the patient record (EHR encounter diagnosis). */
  ehrDiagnosis: 32020,
  /**
   * Procedure recorded in the EHR (`procedure_type_concept_id`).
   *
   * 32817 "EHR" deliberately, NOT a claim/billing type concept: our acts come from the clinical
   * record, and typing them as claims would misrepresent their provenance to any analyst who trusts
   * the type concept — which is exactly what it is for.
   */
  ehrProcedure: 32817,
} as const

/** Standard OMOP Visit concept (Visit domain). Every visit is ambulatory. */
export const VISIT_CONCEPT_ID = {
  outpatient: 9202,
} as const

/** CDM version produced by this export. */
export const CDM_VERSION = '5.4' as const

/**
 * `cdm_version_concept_id`: vocabulary concept describing CDM version. Exact value depends on OMOP
 * vocabulary loaded in the target warehouse; cannot resolve offline without embedding vocabulary.
 * Default = 0 (unresolved, honest) — warehouse fixes/validates at load. Overridable via export
 * metadata if deployer knows the value.
 */
export const DEFAULT_CDM_VERSION_CONCEPT_ID = NO_MATCHING_CONCEPT
