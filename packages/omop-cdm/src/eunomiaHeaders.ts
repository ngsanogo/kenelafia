/**
 * CSV header lines from OHDSI EunomiaDatasets GiBleed 5.3 (field names only — no rows).
 *
 * Why headers only, not the corpus:
 * - OMOP is an export boundary here (`ARCHITECTURE.md`); the chart is never an OMOP store.
 * - The warehouse path left the product (D23 / analytics out); Eunomia is for local CDM checks.
 * - GiBleed rows carry Athena `concept_id` values (SNOMED and others) the public tree must not
 *   redistribute (ADR 0012). Headers are CDM column names already covered by the OHDSI CDM notice.
 *
 * Full zip (Apache-2.0 hosting): `pnpm eunomia:fetch` → `var/eunomia/` (gitignored).
 * Source: EunomiaDatasets commit `a11ad148a6b1b1fafb75a1e40c504c887db76fa4`, `datasets/GiBleed/GiBleed_5.3.zip`
 */
import { CDM_TABLE, type CdmTableName } from './cdm.js'

/** Uppercase headers as shipped in GiBleed_5.3 (Synthea-derived, OHDSI EunomiaDatasets). */
export const EUNOMIA_GIBLEED_5_3_HEADERS: Partial<Record<CdmTableName, readonly string[]>> = {
  [CDM_TABLE.person]: [
    'PERSON_ID',
    'GENDER_CONCEPT_ID',
    'YEAR_OF_BIRTH',
    'MONTH_OF_BIRTH',
    'DAY_OF_BIRTH',
    'BIRTH_DATETIME',
    'RACE_CONCEPT_ID',
    'ETHNICITY_CONCEPT_ID',
    'LOCATION_ID',
    'PROVIDER_ID',
    'CARE_SITE_ID',
    'PERSON_SOURCE_VALUE',
    'GENDER_SOURCE_VALUE',
    'GENDER_SOURCE_CONCEPT_ID',
    'RACE_SOURCE_VALUE',
    'RACE_SOURCE_CONCEPT_ID',
    'ETHNICITY_SOURCE_VALUE',
    'ETHNICITY_SOURCE_CONCEPT_ID',
  ],
  [CDM_TABLE.observationPeriod]: [
    'OBSERVATION_PERIOD_ID',
    'PERSON_ID',
    'OBSERVATION_PERIOD_START_DATE',
    'OBSERVATION_PERIOD_END_DATE',
    'PERIOD_TYPE_CONCEPT_ID',
  ],
  [CDM_TABLE.visitOccurrence]: [
    'VISIT_OCCURRENCE_ID',
    'PERSON_ID',
    'VISIT_CONCEPT_ID',
    'VISIT_START_DATE',
    'VISIT_START_DATETIME',
    'VISIT_END_DATE',
    'VISIT_END_DATETIME',
    'VISIT_TYPE_CONCEPT_ID',
    'PROVIDER_ID',
    'CARE_SITE_ID',
    'VISIT_SOURCE_VALUE',
    'VISIT_SOURCE_CONCEPT_ID',
    'ADMITTING_SOURCE_CONCEPT_ID',
    'ADMITTING_SOURCE_VALUE',
    'DISCHARGE_TO_CONCEPT_ID',
    'DISCHARGE_TO_SOURCE_VALUE',
    'PRECEDING_VISIT_OCCURRENCE_ID',
  ],
  [CDM_TABLE.conditionOccurrence]: [
    'CONDITION_OCCURRENCE_ID',
    'PERSON_ID',
    'CONDITION_CONCEPT_ID',
    'CONDITION_START_DATE',
    'CONDITION_START_DATETIME',
    'CONDITION_END_DATE',
    'CONDITION_END_DATETIME',
    'CONDITION_TYPE_CONCEPT_ID',
    'STOP_REASON',
    'PROVIDER_ID',
    'VISIT_OCCURRENCE_ID',
    'VISIT_DETAIL_ID',
    'CONDITION_SOURCE_VALUE',
    'CONDITION_SOURCE_CONCEPT_ID',
    'CONDITION_STATUS_SOURCE_VALUE',
    'CONDITION_STATUS_CONCEPT_ID',
  ],
  [CDM_TABLE.cdmSource]: [
    'CDM_SOURCE_NAME',
    'CDM_SOURCE_ABBREVIATION',
    'CDM_HOLDER',
    'SOURCE_DESCRIPTION',
    'SOURCE_DOCUMENTATION_REFERENCE',
    'CDM_ETL_REFERENCE',
    'SOURCE_RELEASE_DATE',
    'CDM_RELEASE_DATE',
    'CDM_VERSION',
    'VOCABULARY_VERSION',
  ],
  [CDM_TABLE.measurement]: [
    'MEASUREMENT_ID',
    'PERSON_ID',
    'MEASUREMENT_CONCEPT_ID',
    'MEASUREMENT_DATE',
    'MEASUREMENT_DATETIME',
    'MEASUREMENT_TIME',
    'MEASUREMENT_TYPE_CONCEPT_ID',
    'OPERATOR_CONCEPT_ID',
    'VALUE_AS_NUMBER',
    'VALUE_AS_CONCEPT_ID',
    'UNIT_CONCEPT_ID',
    'RANGE_LOW',
    'RANGE_HIGH',
    'PROVIDER_ID',
    'VISIT_OCCURRENCE_ID',
    'VISIT_DETAIL_ID',
    'MEASUREMENT_SOURCE_VALUE',
    'MEASUREMENT_SOURCE_CONCEPT_ID',
    'UNIT_SOURCE_VALUE',
    'VALUE_SOURCE_VALUE',
  ],
  [CDM_TABLE.clinicalObservation]: [
    'OBSERVATION_ID',
    'PERSON_ID',
    'OBSERVATION_CONCEPT_ID',
    'OBSERVATION_DATE',
    'OBSERVATION_DATETIME',
    'OBSERVATION_TYPE_CONCEPT_ID',
    'VALUE_AS_NUMBER',
    'VALUE_AS_STRING',
    'VALUE_AS_CONCEPT_ID',
    'QUALIFIER_CONCEPT_ID',
    'UNIT_CONCEPT_ID',
    'PROVIDER_ID',
    'VISIT_OCCURRENCE_ID',
    'VISIT_DETAIL_ID',
    'OBSERVATION_SOURCE_VALUE',
    'OBSERVATION_SOURCE_CONCEPT_ID',
    'UNIT_SOURCE_VALUE',
    'QUALIFIER_SOURCE_VALUE',
  ],
  [CDM_TABLE.drugExposure]: [
    'DRUG_EXPOSURE_ID',
    'PERSON_ID',
    'DRUG_CONCEPT_ID',
    'DRUG_EXPOSURE_START_DATE',
    'DRUG_EXPOSURE_START_DATETIME',
    'DRUG_EXPOSURE_END_DATE',
    'DRUG_EXPOSURE_END_DATETIME',
    'VERBATIM_END_DATE',
    'DRUG_TYPE_CONCEPT_ID',
    'STOP_REASON',
    'REFILLS',
    'QUANTITY',
    'DAYS_SUPPLY',
    'SIG',
    'ROUTE_CONCEPT_ID',
    'LOT_NUMBER',
    'PROVIDER_ID',
    'VISIT_OCCURRENCE_ID',
    'VISIT_DETAIL_ID',
    'DRUG_SOURCE_VALUE',
    'DRUG_SOURCE_CONCEPT_ID',
    'ROUTE_SOURCE_VALUE',
    'DOSE_UNIT_SOURCE_VALUE',
  ],
  [CDM_TABLE.procedureOccurrence]: [
    'PROCEDURE_OCCURRENCE_ID',
    'PERSON_ID',
    'PROCEDURE_CONCEPT_ID',
    'PROCEDURE_DATE',
    'PROCEDURE_DATETIME',
    'PROCEDURE_TYPE_CONCEPT_ID',
    'MODIFIER_CONCEPT_ID',
    'QUANTITY',
    'PROVIDER_ID',
    'VISIT_OCCURRENCE_ID',
    'VISIT_DETAIL_ID',
    'PROCEDURE_SOURCE_VALUE',
    'PROCEDURE_SOURCE_CONCEPT_ID',
    'MODIFIER_SOURCE_VALUE',
  ],
}

/**
 * Our CDM 5.4 fields that GiBleed 5.3 does not carry under the same name.
 * Renames (admitting → admitted_from) and 5.4 additions — not a licence escape hatch for vocab.
 */
export const EUNOMIA_GIBLEED_5_3_FIELD_ALIASES: Partial<
  Record<CdmTableName, Readonly<Record<string, string>>>
> = {
  [CDM_TABLE.visitOccurrence]: {
    admitted_from_concept_id: 'admitting_source_concept_id',
    admitted_from_source_value: 'admitting_source_value',
    discharged_to_concept_id: 'discharge_to_concept_id',
    discharged_to_source_value: 'discharge_to_source_value',
  },
}

/** Fields we emit that exist only in CDM 5.4+ (absent from GiBleed 5.3 headers). */
export const EUNOMIA_CDM_5_4_ONLY_FIELDS: Partial<Record<CdmTableName, readonly string[]>> = {
  [CDM_TABLE.cdmSource]: ['cdm_version_concept_id'],
  [CDM_TABLE.visitOccurrence]: ['parent_visit_occurrence_id'],
  [CDM_TABLE.conditionOccurrence]: ['condition_status_source_concept_id'],
  [CDM_TABLE.measurement]: [
    'unit_source_concept_id',
    'value_source_concept_id',
    'measurement_event_id',
    'meas_event_field_concept_id',
  ],
  [CDM_TABLE.clinicalObservation]: [
    'unit_source_concept_id',
    'value_source_value',
    'value_source_concept_id',
    'observation_event_id',
    'obs_event_field_concept_id',
  ],
  [CDM_TABLE.procedureOccurrence]: ['procedure_end_date', 'procedure_end_datetime'],
}
