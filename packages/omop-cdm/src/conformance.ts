import type { CdmExport, CdmTableName } from './cdm.js'
import { CDM_TABLE } from './cdm.js'
import { CDM_SPECS, type CdmFieldSpec } from './spec.js'
import { GENDER_CONCEPT_ID, NO_MATCHING_CONCEPT } from './vocabulary.js'

/**
 * CONFORMANCE check for an OMOP CDM 5.4 export — the "teeth" that make the app *OMOP-compatible BY
 * DESIGN*: a test fails as soon as export deviates from official spec (`spec.ts`) or CDM structural
 * invariants. Inspired by OHDSI *Data Quality Dashboard* checks, in a local minimal version (full DQD
 * runs at warehouse).
 *
 * Three control families: (1) REQUIRED field present + correctly typed + varchar not truncated;
 * (2) UNIQUE primary key; (3) REFERENTIAL integrity + business invariants (expected coded gender,
 * plausible year, period start ≤ end, observation period person_id exists).
 */

export interface ConformanceViolation {
  table: CdmTableName
  /** Faulty row index (0-based) or `-1` for table-level violation. */
  row: number
  field?: string
  message: string
}

type Row = Record<string, unknown>

function isMissing(v: unknown): boolean {
  return v == null || v === ''
}

function checkField(
  table: CdmTableName,
  row: Row,
  i: number,
  f: CdmFieldSpec,
  out: ConformanceViolation[],
): void {
  const v = row[f.name]
  if (isMissing(v)) {
    if (f.required) out.push({ table, row: i, field: f.name, message: 'required field missing (NULL)' })
    return // optional missing field is valid; nothing else to check
  }
  if (f.type === 'integer') {
    if (typeof v !== 'number' || !Number.isInteger(v)) {
      out.push({ table, row: i, field: f.name, message: `integer expected, got ${typeof v}` })
    }
  } else if (f.type === 'float') {
    if (typeof v !== 'number' || Number.isNaN(v)) {
      out.push({ table, row: i, field: f.name, message: `number expected, got ${typeof v}` })
    }
  } else if (f.type === 'date') {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      out.push({ table, row: i, field: f.name, message: 'YYYY-MM-DD date expected' })
    }
  } else if (f.type === 'datetime') {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(v)) {
      out.push({ table, row: i, field: f.name, message: 'YYYY-MM-DD hh:mm:ss datetime expected' })
    }
  } else {
    // varchar
    if (typeof v !== 'string') {
      out.push({ table, row: i, field: f.name, message: `string expected, got ${typeof v}` })
    } else if (f.maxLen != null && v.length > f.maxLen) {
      out.push({ table, row: i, field: f.name, message: `exceeds varchar(${f.maxLen})` })
    }
  }
}

/** Generic spec-driven check: required fields + types + lengths + PK uniqueness. */
function checkAgainstSpec(table: CdmTableName, rows: Row[], out: ConformanceViolation[]): void {
  const spec = CDM_SPECS[table]
  const pk = spec.fields.find((f) => f.primaryKey)
  const seen = new Set<unknown>()
  rows.forEach((row, i) => {
    for (const f of spec.fields) checkField(table, row, i, f, out)
    if (pk) {
      const key = row[pk.name]
      if (seen.has(key)) {
        out.push({ table, row: i, field: pk.name, message: `duplicate primary key: ${String(key)}` })
      }
      seen.add(key)
    }
  })
}

/** Full CDM export check. Returns violation list (empty = conformant). */
export function checkCdmConformance(exp: CdmExport): ConformanceViolation[] {
  const out: ConformanceViolation[] = []

  checkAgainstSpec(CDM_TABLE.cdmSource, exp.cdm_source as unknown as Row[], out)
  checkAgainstSpec(CDM_TABLE.person, exp.person as unknown as Row[], out)
  checkAgainstSpec(CDM_TABLE.observationPeriod, exp.observation_period as unknown as Row[], out)
  checkAgainstSpec(CDM_TABLE.visitOccurrence, (exp.visit_occurrence ?? []) as unknown as Row[], out)
  checkAgainstSpec(
    CDM_TABLE.conditionOccurrence,
    (exp.condition_occurrence ?? []) as unknown as Row[],
    out,
  )
  checkAgainstSpec(CDM_TABLE.measurement, (exp.measurement ?? []) as unknown as Row[], out)
  checkAgainstSpec(CDM_TABLE.clinicalObservation, (exp.observation ?? []) as unknown as Row[], out)
  checkAgainstSpec(CDM_TABLE.drugExposure, (exp.drug_exposure ?? []) as unknown as Row[], out)
  checkAgainstSpec(
    CDM_TABLE.procedureOccurrence,
    (exp.procedure_occurrence ?? []) as unknown as Row[],
    out,
  )

  // cdm_source: exactly one metadata row expected.
  if (exp.cdm_source.length !== 1) {
    out.push({
      table: CDM_TABLE.cdmSource,
      row: -1,
      message: `cdm_source must contain 1 row, contains ${exp.cdm_source.length}`,
    })
  }

  // person: business invariants beyond typing.
  const allowedGender = new Set<number>([
    GENDER_CONCEPT_ID.male,
    GENDER_CONCEPT_ID.female,
    NO_MATCHING_CONCEPT,
  ])
  const personIds = new Set<number>()
  const visitIds = new Set<number>()
  exp.person.forEach((p, i) => {
    personIds.add(p.person_id)
    if (!allowedGender.has(p.gender_concept_id)) {
      out.push({
        table: CDM_TABLE.person,
        row: i,
        field: 'gender_concept_id',
        message: `unexpected gender concept: ${p.gender_concept_id}`,
      })
    }
    if (p.year_of_birth < 1900 || p.year_of_birth > 2200) {
      out.push({
        table: CDM_TABLE.person,
        row: i,
        field: 'year_of_birth',
        message: `implausible birth year: ${p.year_of_birth}`,
      })
    }
  })

  // observation_period: referential integrity + start ≤ end.
  exp.observation_period.forEach((op, i) => {
    if (!personIds.has(op.person_id)) {
      out.push({
        table: CDM_TABLE.observationPeriod,
        row: i,
        field: 'person_id',
        message: `person_id ${op.person_id} missing from person table`,
      })
    }
    if (op.observation_period_start_date > op.observation_period_end_date) {
      out.push({
        table: CDM_TABLE.observationPeriod,
        row: i,
        field: 'observation_period_end_date',
        message: 'period start after end',
      })
    }
  })

  // visit_occurrence: referential integrity + consistent dates.
  ;(exp.visit_occurrence ?? []).forEach((vo, i) => {
    visitIds.add(vo.visit_occurrence_id)
    if (!personIds.has(vo.person_id)) {
      out.push({
        table: CDM_TABLE.visitOccurrence,
        row: i,
        field: 'person_id',
        message: `person_id ${vo.person_id} missing from person table`,
      })
    }
    if (vo.visit_end_date && vo.visit_start_date > vo.visit_end_date) {
      out.push({
        table: CDM_TABLE.visitOccurrence,
        row: i,
        field: 'visit_end_date',
        message: 'visit start after end',
      })
    }
  })

  // condition_occurrence: referential integrity to person (+ visit when set).
  ;(exp.condition_occurrence ?? []).forEach((co, i) => {
    if (!personIds.has(co.person_id)) {
      out.push({
        table: CDM_TABLE.conditionOccurrence,
        row: i,
        field: 'person_id',
        message: `person_id ${co.person_id} missing from person table`,
      })
    }
    if (co.condition_end_date && co.condition_start_date > co.condition_end_date) {
      out.push({
        table: CDM_TABLE.conditionOccurrence,
        row: i,
        field: 'condition_end_date',
        message: 'condition start after end',
      })
    }
    if (co.visit_occurrence_id != null && !visitIds.has(co.visit_occurrence_id)) {
      out.push({
        table: CDM_TABLE.conditionOccurrence,
        row: i,
        field: 'visit_occurrence_id',
        message: `visit_occurrence_id ${co.visit_occurrence_id} missing from visit_occurrence table`,
      })
    }
  })

  const fkPersonVisit = (
    table: CdmTableName,
    rows: { person_id: number; visit_occurrence_id: number | null }[],
  ) => {
    rows.forEach((row, i) => {
      if (!personIds.has(row.person_id)) {
        out.push({
          table,
          row: i,
          field: 'person_id',
          message: `person_id ${row.person_id} missing from person table`,
        })
      }
      if (row.visit_occurrence_id != null && !visitIds.has(row.visit_occurrence_id)) {
        out.push({
          table,
          row: i,
          field: 'visit_occurrence_id',
          message: `visit_occurrence_id ${row.visit_occurrence_id} missing from visit_occurrence table`,
        })
      }
    })
  }

  fkPersonVisit(CDM_TABLE.measurement, exp.measurement ?? [])
  fkPersonVisit(CDM_TABLE.clinicalObservation, exp.observation ?? [])
  fkPersonVisit(CDM_TABLE.drugExposure, exp.drug_exposure ?? [])
  fkPersonVisit(CDM_TABLE.procedureOccurrence, exp.procedure_occurrence ?? [])

  return out
}

/** Throws if export is not conformant (tests / strict guard). */
export function assertCdmConformant(exp: CdmExport): void {
  const violations = checkCdmConformance(exp)
  if (violations.length > 0) {
    const detail = violations
      .slice(0, 10)
      .map((v) => `${v.table}[${v.row}]${v.field ? '.' + v.field : ''}: ${v.message}`)
      .join(' ; ')
    throw new Error(`Non-conformant OMOP export (${violations.length}): ${detail}`)
  }
}
