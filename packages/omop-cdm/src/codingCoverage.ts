import type { CdmExport } from './cdm.js'

/**
 * Coding coverage — an HONEST, client-side proxy for how much of an OMOP export the target research
 * warehouse will be able to map to STANDARD concepts.
 *
 * Why this exists. OMOP identifies everything by integer `concept_id` from the Athena vocabulary,
 * which we deliberately do NOT embed offline (multi-GB, bundle budget — see `vocabulary.ts`). Every
 * `*_concept_id` therefore leaves as `0` ("No matching concept") and is resolved at WAREHOUSE LOAD
 * from the `*_source_value` columns we DO populate. `concept_id = 0` is thus BY DESIGN, not a defect
 * — but it hides a question the exporter still needs answered: *of the codes we ship, how
 * many carry a recognised standard vocabulary code the warehouse can actually resolve, versus a
 * local-only code that will stay at 0?* An export can be perfectly conformant and scientifically
 * unusable at the same time; this metric makes that visible at export time so "OMOP export produced"
 * is never mistaken for "OMOP export mappable".
 *
 * This is a PROXY, not the truth: without the warehouse vocabulary we cannot know the true resolution
 * rate. We measure the NECESSARY condition — the source value carries a code SHAPED like the standard
 * vocabulary expected for that table (ICD-10 for conditions, LOINC for measurements and
 * observations). A local sentinel (`DX|…`, `LAB|…`, `ALLERGY|…`), a bare internal code, or an empty
 * value counts as local-only. Recognition is POSITIVE only: anything that does not match the expected
 * shape is counted local-only, the conservative and honest direction (we never overstate
 * mappability).
 *
 * `drug_exposure` is left out on purpose: medicines and vaccines always leave under the catalogue's
 * local code (`DRUG|…`, `VACCINE|…`), because the repository carries no drug classification, and
 * the warehouse resolves them through its curated mapping. A rate that can only read 0 % would say
 * nothing.
 */

// Standard vocabulary code recognizers — a NECESSARY condition for warehouse mappability, never proof
// (we lack the Athena vocabulary offline). Recognition is POSITIVE and conservative: anything that does
// not match is counted local-only. Each recognizer rejects a structurally-impossible code rather than
// waving it through, so the metric never OVERSTATES mappability.

const ICD10 = /^[A-Z]\d{2}(?:\.[0-9A-Z]+)?$/

/** LOINC shape: 1–7 digits, a dash, one check digit. The VALUE of the check digit is verified below. */
const LOINC_SHAPE = /^(\d{1,7})-(\d)$/

/**
 * LOINC Mod-10 check digit (the "double-add-double" algorithm of the LOINC manual): weight the number
 * part 2,1,2,1… from the RIGHTMOST digit, subtract 9 from any product over 9, sum, and the check digit
 * makes the total a multiple of 10. Verified against published codes in `codingCoverage.test.ts`
 * (2160-0, 718-7, 4548-4). Checking the digit, not just the shape, keeps the "never overstate
 * mappability" guarantee honest: a transposed or mistyped LOINC (right shape, wrong check digit) no
 * longer counts as standard-coded.
 */
export function loincCheckDigit(numberPart: string): number {
  const digits = [...numberPart].map(Number)
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    // Rightmost digit (last index) carries weight 2, alternating 1,2,1,… leftward.
    const weight = (digits.length - 1 - i) % 2 === 0 ? 2 : 1
    const product = digits[i] * weight
    sum += product > 9 ? product - 9 : product
  }
  return (10 - (sum % 10)) % 10
}

/** Recognises a LOINC code of valid shape AND correct Mod-10 check digit. Exported for the test. */
export function recognizeLoinc(value: string): boolean {
  const m = LOINC_SHAPE.exec(value)
  return m != null && loincCheckDigit(m[1]) === Number(m[2])
}

type StandardVocabulary = 'ICD-10' | 'LOINC'

interface TableCoverage {
  /** Standard vocabulary the warehouse would resolve this table's source codes against. */
  system: StandardVocabulary
  total: number
  /** Rows whose `*_source_value` carries a recognised standard code (mappable at the warehouse). */
  standardCoded: number
  /** Rows carrying only a local sentinel / bare internal code / empty value (→ `concept_id = 0`). */
  localOnly: number
  /** `standardCoded / total` in [0, 1], or `null` when the table is empty (no rate to report). */
  ratio: number | null
}

export interface CodingCoverage {
  byTable: {
    condition_occurrence: TableCoverage
    measurement: TableCoverage
    observation: TableCoverage
  }
  /** Aggregate over every row of the three tables above. */
  overall: { total: number; standardCoded: number; ratio: number | null }
}

function coverageOf(
  system: StandardVocabulary,
  recognize: (value: string) => boolean,
  values: (string | null)[],
): TableCoverage {
  let standardCoded = 0
  for (const v of values) if (v != null && recognize(v)) standardCoded += 1
  const total = values.length
  return {
    system,
    total,
    standardCoded,
    localOnly: total - standardCoded,
    ratio: total === 0 ? null : standardCoded / total,
  }
}

/**
 * Measures standard-vocabulary coverage of a built CDM export. Restricted to the three tables
 * whose source value may carry a standard code — `person`/`visit_occurrence` use structural
 * concepts (gender, visit type) already resolved offline, so they carry no mapping risk and would
 * only dilute the signal.
 */
export function computeCodingCoverage(cdm: CdmExport): CodingCoverage {
  const condition_occurrence = coverageOf(
    'ICD-10',
    (v) => ICD10.test(v),
    cdm.condition_occurrence.map((r) => r.condition_source_value),
  )
  const measurement = coverageOf(
    'LOINC',
    recognizeLoinc,
    cdm.measurement.map((r) => r.measurement_source_value),
  )
  const observation = coverageOf(
    'LOINC',
    recognizeLoinc,
    cdm.observation.map((r) => r.observation_source_value),
  )
  const tables = [condition_occurrence, measurement, observation]
  const total = tables.reduce((s, t) => s + t.total, 0)
  const standardCoded = tables.reduce((s, t) => s + t.standardCoded, 0)
  return {
    byTable: { condition_occurrence, measurement, observation },
    overall: { total, standardCoded, ratio: total === 0 ? null : standardCoded / total },
  }
}

/** Rounds a ratio in [0, 1] to an integer percentage; `null` (empty table) stays `null`. */
export function coveragePercent(ratio: number | null): number | null {
  return ratio == null ? null : Math.round(ratio * 100)
}
