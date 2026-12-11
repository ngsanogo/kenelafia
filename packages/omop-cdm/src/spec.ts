import { CDM_TABLE, type CdmTableName } from './cdm.js'

/**
 * OMOP CDM 5.4 field spec. SSOT for CSV column order/names (`csv.ts`) and conformance
 * (`conformance.ts`); no reference file in-repo, so tests prove the export conforms to THIS file,
 * not to live OMOP.
 *
 * The table and field names, their order, the required flags, the types, the varchar lengths and
 * the primary keys are copied from the OHDSI Common Data Model, version 5.4
 * (https://github.com/OHDSI/CommonDataModel): `OMOP_CDMv5.4_Field_Level.csv` and the PostgreSQL DDL.
 * That work is licensed under the Apache License, Version 2.0 (`LICENSES/Apache-2.0.txt` at the
 * repository root, and NOTICE). Changes: only the tables the export writes are kept, rewritten as
 * TypeScript objects.
 */

type CdmFieldType = 'integer' | 'float' | 'date' | 'datetime' | 'varchar'

export interface CdmFieldSpec {
  name: string
  /** `isRequired = Yes` in OMOP spec → NOT NULL (CSV must not leave this field empty). */
  required: boolean
  type: CdmFieldType
  /** Max length for varchar (from DDL) — beyond this, row would truncate on insert. */
  maxLen?: number
  /** Table primary key (uniqueness enforced). */
  primaryKey?: boolean
}

export interface CdmTableSpec {
  table: CdmTableName
  fields: CdmFieldSpec[]
}

const PERSON: CdmTableSpec = {
  table: CDM_TABLE.person,
  fields: [
    { name: 'person_id', required: true, type: 'integer', primaryKey: true },
    { name: 'gender_concept_id', required: true, type: 'integer' },
    { name: 'year_of_birth', required: true, type: 'integer' },
    { name: 'month_of_birth', required: false, type: 'integer' },
    { name: 'day_of_birth', required: false, type: 'integer' },
    { name: 'birth_datetime', required: false, type: 'datetime' },
    { name: 'race_concept_id', required: true, type: 'integer' },
    { name: 'ethnicity_concept_id', required: true, type: 'integer' },
    { name: 'location_id', required: false, type: 'integer' },
    { name: 'provider_id', required: false, type: 'integer' },
    { name: 'care_site_id', required: false, type: 'integer' },
    { name: 'person_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'gender_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'gender_source_concept_id', required: false, type: 'integer' },
    { name: 'race_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'race_source_concept_id', required: false, type: 'integer' },
    { name: 'ethnicity_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'ethnicity_source_concept_id', required: false, type: 'integer' },
  ],
}

const OBSERVATION_PERIOD: CdmTableSpec = {
  table: CDM_TABLE.observationPeriod,
  fields: [
    { name: 'observation_period_id', required: true, type: 'integer', primaryKey: true },
    { name: 'person_id', required: true, type: 'integer' },
    { name: 'observation_period_start_date', required: true, type: 'date' },
    { name: 'observation_period_end_date', required: true, type: 'date' },
    { name: 'period_type_concept_id', required: true, type: 'integer' },
  ],
}

const VISIT_OCCURRENCE: CdmTableSpec = {
  table: CDM_TABLE.visitOccurrence,
  fields: [
    { name: 'visit_occurrence_id', required: true, type: 'integer', primaryKey: true },
    { name: 'person_id', required: true, type: 'integer' },
    { name: 'visit_concept_id', required: true, type: 'integer' },
    { name: 'visit_start_date', required: true, type: 'date' },
    { name: 'visit_start_datetime', required: false, type: 'datetime' },
    // CDM 5.4 requires visit_end_date; ongoing stays impute end = start (buildVisitOccurrence).
    { name: 'visit_end_date', required: true, type: 'date' },
    { name: 'visit_end_datetime', required: false, type: 'datetime' },
    { name: 'visit_type_concept_id', required: true, type: 'integer' },
    { name: 'provider_id', required: false, type: 'integer' },
    { name: 'care_site_id', required: false, type: 'integer' },
    { name: 'visit_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'visit_source_concept_id', required: false, type: 'integer' },
    { name: 'admitted_from_concept_id', required: false, type: 'integer' },
    { name: 'admitted_from_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'discharged_to_concept_id', required: false, type: 'integer' },
    { name: 'discharged_to_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'preceding_visit_occurrence_id', required: false, type: 'integer' },
    { name: 'parent_visit_occurrence_id', required: false, type: 'integer' },
  ],
}

const CONDITION_OCCURRENCE: CdmTableSpec = {
  table: CDM_TABLE.conditionOccurrence,
  fields: [
    { name: 'condition_occurrence_id', required: true, type: 'integer', primaryKey: true },
    { name: 'person_id', required: true, type: 'integer' },
    { name: 'condition_concept_id', required: true, type: 'integer' },
    { name: 'condition_start_date', required: true, type: 'date' },
    { name: 'condition_start_datetime', required: false, type: 'datetime' },
    { name: 'condition_end_date', required: false, type: 'date' },
    { name: 'condition_end_datetime', required: false, type: 'datetime' },
    { name: 'condition_type_concept_id', required: true, type: 'integer' },
    { name: 'condition_status_concept_id', required: false, type: 'integer' },
    { name: 'stop_reason', required: false, type: 'varchar', maxLen: 20 },
    { name: 'provider_id', required: false, type: 'integer' },
    { name: 'visit_occurrence_id', required: false, type: 'integer' },
    { name: 'visit_detail_id', required: false, type: 'integer' },
    { name: 'condition_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'condition_source_concept_id', required: false, type: 'integer' },
    { name: 'condition_status_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'condition_status_source_concept_id', required: false, type: 'integer' },
  ],
}

const CDM_SOURCE: CdmTableSpec = {
  table: CDM_TABLE.cdmSource,
  fields: [
    { name: 'cdm_source_name', required: true, type: 'varchar', maxLen: 255 },
    { name: 'cdm_source_abbreviation', required: true, type: 'varchar', maxLen: 25 },
    { name: 'cdm_holder', required: true, type: 'varchar', maxLen: 255 },
    { name: 'source_description', required: false, type: 'varchar' },
    { name: 'source_documentation_reference', required: false, type: 'varchar', maxLen: 255 },
    { name: 'cdm_etl_reference', required: false, type: 'varchar', maxLen: 255 },
    { name: 'source_release_date', required: true, type: 'date' },
    { name: 'cdm_release_date', required: true, type: 'date' },
    { name: 'cdm_version', required: false, type: 'varchar', maxLen: 10 },
    { name: 'cdm_version_concept_id', required: true, type: 'integer' },
    { name: 'vocabulary_version', required: true, type: 'varchar', maxLen: 20 },
  ],
}

const MEASUREMENT: CdmTableSpec = {
  table: CDM_TABLE.measurement,
  fields: [
    { name: 'measurement_id', required: true, type: 'integer', primaryKey: true },
    { name: 'person_id', required: true, type: 'integer' },
    { name: 'measurement_concept_id', required: true, type: 'integer' },
    { name: 'measurement_date', required: true, type: 'date' },
    { name: 'measurement_datetime', required: false, type: 'datetime' },
    { name: 'measurement_time', required: false, type: 'varchar', maxLen: 10 },
    { name: 'measurement_type_concept_id', required: true, type: 'integer' },
    { name: 'operator_concept_id', required: false, type: 'integer' },
    { name: 'value_as_number', required: false, type: 'float' },
    { name: 'value_as_concept_id', required: false, type: 'integer' },
    { name: 'unit_concept_id', required: false, type: 'integer' },
    { name: 'range_low', required: false, type: 'integer' },
    { name: 'range_high', required: false, type: 'integer' },
    { name: 'provider_id', required: false, type: 'integer' },
    { name: 'visit_occurrence_id', required: false, type: 'integer' },
    { name: 'visit_detail_id', required: false, type: 'integer' },
    { name: 'measurement_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'measurement_source_concept_id', required: false, type: 'integer' },
    { name: 'unit_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'unit_source_concept_id', required: false, type: 'integer' },
    { name: 'value_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'value_source_concept_id', required: false, type: 'integer' },
    { name: 'measurement_event_id', required: false, type: 'integer' },
    { name: 'meas_event_field_concept_id', required: false, type: 'integer' },
  ],
}

const CLINICAL_OBSERVATION: CdmTableSpec = {
  table: CDM_TABLE.clinicalObservation,
  fields: [
    { name: 'observation_id', required: true, type: 'integer', primaryKey: true },
    { name: 'person_id', required: true, type: 'integer' },
    { name: 'observation_concept_id', required: true, type: 'integer' },
    { name: 'observation_date', required: true, type: 'date' },
    { name: 'observation_datetime', required: false, type: 'datetime' },
    { name: 'observation_type_concept_id', required: true, type: 'integer' },
    { name: 'value_as_number', required: false, type: 'float' },
    { name: 'value_as_string', required: false, type: 'varchar', maxLen: 60 },
    { name: 'value_as_concept_id', required: false, type: 'integer' },
    { name: 'qualifier_concept_id', required: false, type: 'integer' },
    { name: 'unit_concept_id', required: false, type: 'integer' },
    { name: 'provider_id', required: false, type: 'integer' },
    { name: 'visit_occurrence_id', required: false, type: 'integer' },
    { name: 'visit_detail_id', required: false, type: 'integer' },
    { name: 'observation_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'observation_source_concept_id', required: false, type: 'integer' },
    { name: 'unit_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'unit_source_concept_id', required: false, type: 'integer' },
    { name: 'value_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'value_source_concept_id', required: false, type: 'integer' },
    { name: 'observation_event_id', required: false, type: 'integer' },
    { name: 'obs_event_field_concept_id', required: false, type: 'integer' },
  ],
}

const DRUG_EXPOSURE: CdmTableSpec = {
  table: CDM_TABLE.drugExposure,
  fields: [
    { name: 'drug_exposure_id', required: true, type: 'integer', primaryKey: true },
    { name: 'person_id', required: true, type: 'integer' },
    { name: 'drug_concept_id', required: true, type: 'integer' },
    { name: 'drug_exposure_start_date', required: true, type: 'date' },
    { name: 'drug_exposure_start_datetime', required: false, type: 'datetime' },
    { name: 'drug_exposure_end_date', required: true, type: 'date' },
    { name: 'drug_exposure_end_datetime', required: false, type: 'datetime' },
    { name: 'verbatim_end_date', required: false, type: 'date' },
    { name: 'drug_type_concept_id', required: true, type: 'integer' },
    { name: 'stop_reason', required: false, type: 'varchar', maxLen: 20 },
    { name: 'refills', required: false, type: 'integer' },
    { name: 'quantity', required: false, type: 'float' },
    { name: 'days_supply', required: false, type: 'integer' },
    { name: 'sig', required: false, type: 'varchar' },
    { name: 'route_concept_id', required: false, type: 'integer' },
    { name: 'lot_number', required: false, type: 'varchar', maxLen: 50 },
    { name: 'provider_id', required: false, type: 'integer' },
    { name: 'visit_occurrence_id', required: false, type: 'integer' },
    { name: 'visit_detail_id', required: false, type: 'integer' },
    { name: 'drug_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'drug_source_concept_id', required: false, type: 'integer' },
    { name: 'route_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'dose_unit_source_value', required: false, type: 'varchar', maxLen: 50 },
  ],
}

const PROCEDURE_OCCURRENCE: CdmTableSpec = {
  table: CDM_TABLE.procedureOccurrence,
  fields: [
    { name: 'procedure_occurrence_id', required: true, type: 'integer', primaryKey: true },
    { name: 'person_id', required: true, type: 'integer' },
    { name: 'procedure_concept_id', required: true, type: 'integer' },
    { name: 'procedure_date', required: true, type: 'date' },
    { name: 'procedure_datetime', required: false, type: 'datetime' },
    { name: 'procedure_end_date', required: false, type: 'date' },
    { name: 'procedure_end_datetime', required: false, type: 'datetime' },
    { name: 'procedure_type_concept_id', required: true, type: 'integer' },
    { name: 'modifier_concept_id', required: false, type: 'integer' },
    { name: 'quantity', required: false, type: 'integer' },
    { name: 'provider_id', required: false, type: 'integer' },
    { name: 'visit_occurrence_id', required: false, type: 'integer' },
    { name: 'visit_detail_id', required: false, type: 'integer' },
    { name: 'procedure_source_value', required: false, type: 'varchar', maxLen: 50 },
    { name: 'procedure_source_concept_id', required: false, type: 'integer' },
    { name: 'modifier_source_value', required: false, type: 'varchar', maxLen: 50 },
  ],
}

/** Spec per table (order = CSV column order). */
export const CDM_SPECS: Record<CdmTableName, CdmTableSpec> = {
  [CDM_TABLE.cdmSource]: CDM_SOURCE,
  [CDM_TABLE.person]: PERSON,
  [CDM_TABLE.observationPeriod]: OBSERVATION_PERIOD,
  [CDM_TABLE.visitOccurrence]: VISIT_OCCURRENCE,
  [CDM_TABLE.conditionOccurrence]: CONDITION_OCCURRENCE,
  [CDM_TABLE.measurement]: MEASUREMENT,
  [CDM_TABLE.clinicalObservation]: CLINICAL_OBSERVATION,
  [CDM_TABLE.drugExposure]: DRUG_EXPOSURE,
  [CDM_TABLE.procedureOccurrence]: PROCEDURE_OCCURRENCE,
}
