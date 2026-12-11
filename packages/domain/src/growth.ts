/**
 * LMS z-score arithmetic (weight-for-age, length/height-for-age, weight-for-length,
 * BMI-for-age, head-circumference-for-age).
 *
 * Formula: if L ≠ 0, Z = (((y/M)^L) − 1) / (L·S); else Z = ln(y/M) / S.
 * WHO Child Growth Standards tables are copyrighted and not redistributed here — every
 * z-score returns null until a licensed table is present. Fractional ages stay refused.
 *
 * ⛔ §7: a displayed z-score would be arithmetic on a reference. None is shipped.
 * Clinical interpretation must be validated by a clinician before any care decision.
 */

export type GrowthSex = 'male' | 'female'

export type GrowthSexInput = GrowthSex | 'other' | 'unknown'

export interface LmsPoint {
  /** Completed months of age (0 = birth). */
  month: number
  L: number
  M: number
  S: number
}

/** One row of a length-indexed LMS table (recumbent length in cm). */
export interface WflLmsPoint {
  lengthCm: number
  L: number
  M: number
  S: number
}

/**
 * Weight-for-age LMS slots. Empty on purpose — do not paste a copyrighted WHO reference
 * here; a missing score beats an invented one.
 */
export const WFA_BOYS_LMS: readonly LmsPoint[] = []

export const WFA_GIRLS_LMS: readonly LmsPoint[] = []

/** Length/height-for-age LMS slots. Empty for the same reason as {@link WFA_BOYS_LMS}. */
export const LHFA_BOYS_LMS: readonly LmsPoint[] = []

export const LHFA_GIRLS_LMS: readonly LmsPoint[] = []

/** BMI-for-age LMS slots. Empty for the same reason as {@link WFA_BOYS_LMS}. */
export const BMFA_BOYS_LMS: readonly LmsPoint[] = []

export const BMFA_GIRLS_LMS: readonly LmsPoint[] = []

/** Head-circumference-for-age LMS slots. Empty for the same reason as {@link WFA_BOYS_LMS}. */
export const HCFA_BOYS_LMS: readonly LmsPoint[] = []

export const HCFA_GIRLS_LMS: readonly LmsPoint[] = []

/** Weight-for-length LMS slots. Empty for the same reason as {@link WFA_BOYS_LMS}. */
export const WFL_BOYS_LMS: readonly WflLmsPoint[] = []

export const WFL_GIRLS_LMS: readonly WflLmsPoint[] = []

/** LMS z-score for measurement `y` (> 0). Returns `null` when inputs are not usable. */
export function lmsZScore(y: number, L: number, M: number, S: number): number | null {
  if (!(y > 0) || !(M > 0) || !(S > 0) || !Number.isFinite(L)) return null
  if (Math.abs(L) < 1e-9) {
    const z = Math.log(y / M) / S
    return Number.isFinite(z) ? z : null
  }
  const z = (Math.pow(y / M, L) - 1) / (L * S)
  return Number.isFinite(z) ? z : null
}

/**
 * Inverse LMS: weight `y` (kg) at z-score `z` for given L/M/S. Returns `null` when inputs are not
 * usable or the result is not a positive finite weight.
 */
export function lmsValueFromZ(z: number, L: number, M: number, S: number): number | null {
  if (!(M > 0) || !(S > 0) || !Number.isFinite(L) || !Number.isFinite(z)) return null
  let y: number
  if (Math.abs(L) < 1e-9) {
    y = M * Math.exp(S * z)
  } else {
    const inner = L * S * z + 1
    if (!(inner > 0)) return null
    y = M * Math.pow(inner, 1 / L)
  }
  return y > 0 && Number.isFinite(y) ? y : null
}

/** SD levels a chart may draw when a reference table actually has rows. */
export const GROWTH_SD_LEVELS = [-3, -2, 0, 2, 3] as const

/**
 * Weight-for-age nutrition bands (unused until a z-score exists). Cutoffs: z < −3 severe,
 * −3 ≤ z < −2 moderate, −2 ≤ z ≤ +2 normal by this indicator alone, z > +2 overweight risk.
 *
 * ⛔ §7: labels are arithmetic on a z-score. Clinical diagnosis and care decisions require
 * validation by a qualified health professional — other indicators (oedema, MUAC, etc.) may apply.
 */
export type WeightForAgeNutrition = 'severe_acute' | 'moderate_acute' | 'normal' | 'overweight'

/** Classify a computable weight-for-age z-score. Returns `null` for non-finite input. */
export function classifyWeightForAge(z: number): WeightForAgeNutrition | null {
  if (!Number.isFinite(z)) return null
  if (z < -3) return 'severe_acute'
  if (z < -2) return 'moderate_acute'
  if (z <= 2) return 'normal'
  return 'overweight'
}

/**
 * Weight-for-length acute-malnutrition bands — same z cutoffs as weight-for-age.
 * ⛔ §7: labels are arithmetic on a z-score — not a clinical diagnosis.
 */
export type WeightForLengthNutrition = WeightForAgeNutrition

/** Classify a computable weight-for-length z-score. Returns `null` for non-finite input. */
export const classifyWeightForLength = classifyWeightForAge

/**
 * Length/height-for-age stunting bands (same z thresholds as acute malnutrition on weight).
 * ⛔ §7: labels are arithmetic on a z-score — not a clinical diagnosis.
 */
export type HeightForAgeStunting = 'severe_stunting' | 'moderate_stunting' | 'normal' | 'tall'

/** Classify a computable length/height-for-age z-score. Returns `null` for non-finite input. */
export function classifyHeightForAge(z: number): HeightForAgeStunting | null {
  if (!Number.isFinite(z)) return null
  if (z < -3) return 'severe_stunting'
  if (z < -2) return 'moderate_stunting'
  if (z <= 2) return 'normal'
  return 'tall'
}

/**
 * BMI-for-age bands (when a z-score exists): z < −3 severe thin, −3 ≤ z < −2 thin,
 * −2 ≤ z ≤ +2 normal, +2 < z ≤ +3 overweight, z > +3 obesity.
 * ⛔ §7: labels are arithmetic on a z-score — not a clinical diagnosis.
 */
export type BmiForAgeNutrition = 'severe_thin' | 'thin' | 'normal' | 'overweight' | 'obese'

/** Classify a computable BMI-for-age z-score. Returns `null` for non-finite input. */
export function classifyBmiForAge(z: number): BmiForAgeNutrition | null {
  if (!Number.isFinite(z)) return null
  if (z < -3) return 'severe_thin'
  if (z < -2) return 'thin'
  if (z <= 2) return 'normal'
  if (z <= 3) return 'overweight'
  return 'obese'
}

/**
 * Head-circumference-for-age bands (microcephaly / macrocephaly screening).
 * ⛔ §7: labels are arithmetic on a z-score — not a clinical diagnosis.
 */
export type HeadCircumferenceForAgeBand =
  'severe_microcephaly' | 'moderate_microcephaly' | 'normal' | 'macrocephaly'

/** Classify a computable head-circumference-for-age z-score. Returns `null` for non-finite input. */
export function classifyHeadCircumferenceForAge(z: number): HeadCircumferenceForAgeBand | null {
  if (!Number.isFinite(z)) return null
  if (z < -3) return 'severe_microcephaly'
  if (z < -2) return 'moderate_microcephaly'
  if (z <= 2) return 'normal'
  return 'macrocephaly'
}

function lmsTableForSex(
  sex: GrowthSex,
  boys: readonly LmsPoint[],
  girls: readonly LmsPoint[],
): readonly LmsPoint[] {
  return sex === 'female' ? girls : boys
}

function lmsCoveredMonthRange(
  boys: readonly LmsPoint[],
  girls: readonly LmsPoint[],
): {
  min: number
  max: number
} {
  const months = [...boys, ...girls].map((p) => p.month)
  // An empty table covers nothing. Math.min() of an empty list is Infinity, which
  // would make a later "is this age inside?" check meaningless.
  if (months.length === 0) return { min: 0, max: -1 }
  return { min: Math.min(...months), max: Math.max(...months) }
}

function isWithinLmsMonthRange(
  ageMonths: number | null,
  boys: readonly LmsPoint[],
  girls: readonly LmsPoint[],
): boolean {
  if (ageMonths == null || !Number.isFinite(ageMonths)) return false
  const { min, max } = lmsCoveredMonthRange(boys, girls)
  return ageMonths >= min && ageMonths <= max
}

function zScoreFromLmsTables(
  y: number,
  ageMonths: number,
  sex: GrowthSexInput,
  boys: readonly LmsPoint[],
  girls: readonly LmsPoint[],
): number | null {
  if (sex !== 'male' && sex !== 'female') return null
  const point = exactLms(lmsTableForSex(sex, boys, girls), ageMonths)
  if (!point) return null
  return lmsZScore(y, point.L, point.M, point.S)
}

function valueAtZFromLmsTables(
  z: number,
  ageMonths: number,
  sex: GrowthSexInput,
  boys: readonly LmsPoint[],
  girls: readonly LmsPoint[],
): number | null {
  if (sex !== 'male' && sex !== 'female') return null
  const point = exactLms(lmsTableForSex(sex, boys, girls), ageMonths)
  if (!point) return null
  return lmsValueFromZ(z, point.L, point.M, point.S)
}

/**
 * Weight-for-age reference weight (kg) at SD level `z` for an exact completed-month age.
 * Returns `null` when sex or age is not covered by the embedded tables.
 */
export function wfaWeightAtZ(z: number, ageMonths: number, sex: GrowthSexInput): number | null {
  return valueAtZFromLmsTables(z, ageMonths, sex, WFA_BOYS_LMS, WFA_GIRLS_LMS)
}

/** Length/height-for-age reference value (cm) at SD level `z` for an exact completed-month age. */
export function hfaLengthAtZ(z: number, ageMonths: number, sex: GrowthSexInput): number | null {
  return valueAtZFromLmsTables(z, ageMonths, sex, LHFA_BOYS_LMS, LHFA_GIRLS_LMS)
}

/** BMI-for-age reference value (kg/m²) at SD level `z` for an exact completed-month age. */
export function bmfaBmiAtZ(z: number, ageMonths: number, sex: GrowthSexInput): number | null {
  return valueAtZFromLmsTables(z, ageMonths, sex, BMFA_BOYS_LMS, BMFA_GIRLS_LMS)
}

/** Head-circumference-for-age reference value (cm) at SD level `z` for an exact completed-month age. */
export function hcfaHeadCircumferenceAtZ(
  z: number,
  ageMonths: number,
  sex: GrowthSexInput,
): number | null {
  return valueAtZFromLmsTables(z, ageMonths, sex, HCFA_BOYS_LMS, HCFA_GIRLS_LMS)
}

/**
 * LMS row for an exact completed-month age, or null. Not a nearest-match — that would silently
 * score against the wrong month.
 */
export function exactLms(table: readonly LmsPoint[], ageMonths: number): LmsPoint | null {
  if (!Number.isFinite(ageMonths)) return null
  return table.find((p) => p.month === ageMonths) ?? null
}

/**
 * Inclusive completed-month WFA window across both sexes, derived from the tables. Inside it a
 * null z-score is "unavailable"; outside, the indicator does not apply (omit the line).
 */
export function wfaCoveredMonthRange(): { min: number; max: number } {
  return lmsCoveredMonthRange(WFA_BOYS_LMS, WFA_GIRLS_LMS)
}

/** Inclusive completed-month age window for length/height-for-age tables. */
export function hfaCoveredMonthRange(): { min: number; max: number } {
  return lmsCoveredMonthRange(LHFA_BOYS_LMS, LHFA_GIRLS_LMS)
}

/** Inclusive completed-month age window for BMI-for-age tables. */
export function bmfaCoveredMonthRange(): { min: number; max: number } {
  return lmsCoveredMonthRange(BMFA_BOYS_LMS, BMFA_GIRLS_LMS)
}

/** Inclusive completed-month age window for head-circumference-for-age tables. */
export function hcfaCoveredMonthRange(): { min: number; max: number } {
  return lmsCoveredMonthRange(HCFA_BOYS_LMS, HCFA_GIRLS_LMS)
}

/** True when `ageMonths` falls in the embedded WFA age window (see {@link wfaCoveredMonthRange}). */
export function isWithinWfaAgeRange(ageMonths: number | null): boolean {
  return isWithinLmsMonthRange(ageMonths, WFA_BOYS_LMS, WFA_GIRLS_LMS)
}

/** True when `ageMonths` falls in the embedded LHFA age window (see {@link hfaCoveredMonthRange}). */
export function isWithinHfaAgeRange(ageMonths: number | null): boolean {
  return isWithinLmsMonthRange(ageMonths, LHFA_BOYS_LMS, LHFA_GIRLS_LMS)
}

/** True when `ageMonths` falls in the embedded BMI-for-age window. */
export function isWithinBmfaAgeRange(ageMonths: number | null): boolean {
  return isWithinLmsMonthRange(ageMonths, BMFA_BOYS_LMS, BMFA_GIRLS_LMS)
}

/** True when `ageMonths` falls in the embedded HCFA age window. */
export function isWithinHcfaAgeRange(ageMonths: number | null): boolean {
  return isWithinLmsMonthRange(ageMonths, HCFA_BOYS_LMS, HCFA_GIRLS_LMS)
}

/**
 * Weight-for-age z-score. `ageMonths` = completed months from birth; `weightKg` > 0.
 * Sex `other`/`unknown` → `null` (no WHO table).
 */
export function weightForAgeZScore(
  weightKg: number,
  ageMonths: number,
  sex: GrowthSexInput,
): number | null {
  return zScoreFromLmsTables(weightKg, ageMonths, sex, WFA_BOYS_LMS, WFA_GIRLS_LMS)
}

/**
 * Length/height-for-age z-score. Months 0–24 = recumbent length; 25–60 = standing height. The
 * `taille` vital is cm either way — technique is not stored on the observation.
 */
export function heightForAgeZScore(
  lengthCm: number,
  ageMonths: number,
  sex: GrowthSexInput,
): number | null {
  return zScoreFromLmsTables(lengthCm, ageMonths, sex, LHFA_BOYS_LMS, LHFA_GIRLS_LMS)
}

/**
 * BMI-for-age z-score. `bmiKgM2` > 0; `ageMonths` = completed months from birth.
 * Sex `other`/`unknown` → `null` (no WHO table).
 */
export function bmiForAgeZScore(bmiKgM2: number, ageMonths: number, sex: GrowthSexInput): number | null {
  return zScoreFromLmsTables(bmiKgM2, ageMonths, sex, BMFA_BOYS_LMS, BMFA_GIRLS_LMS)
}

/**
 * Head-circumference-for-age z-score. `headCircumferenceCm` > 0; `ageMonths` = completed months.
 * Sex `other`/`unknown` → `null` (no WHO table).
 */
export function headCircumferenceForAgeZScore(
  headCircumferenceCm: number,
  ageMonths: number,
  sex: GrowthSexInput,
): number | null {
  return zScoreFromLmsTables(headCircumferenceCm, ageMonths, sex, HCFA_BOYS_LMS, HCFA_GIRLS_LMS)
}

/**
 * Interpolate LMS parameters at `lengthCm` from a length-indexed table.
 * Returns `null` when length is outside the table span or inputs are not usable.
 * Exact row hits are returned without interpolation; a length between two rows uses
 * linear interpolation in L, M and S.
 */
export function interpolateLmsAtLength(
  table: readonly WflLmsPoint[],
  lengthCm: number,
): Pick<WflLmsPoint, 'L' | 'M' | 'S'> | null {
  if (!(lengthCm > 0) || !Number.isFinite(lengthCm) || table.length === 0) return null
  const first = table[0]
  const last = table.at(-1)
  if (!first || !last) return null
  const min = first.lengthCm
  const max = last.lengthCm
  if (lengthCm < min || lengthCm > max) return null

  const exact = table.find((p) => p.lengthCm === lengthCm)
  if (exact) return { L: exact.L, M: exact.M, S: exact.S }

  let lower: WflLmsPoint | null = null
  let upper: WflLmsPoint | null = null
  for (const point of table) {
    if (point.lengthCm <= lengthCm && (!lower || point.lengthCm > lower.lengthCm)) lower = point
    if (point.lengthCm >= lengthCm && (!upper || point.lengthCm < upper.lengthCm)) upper = point
  }
  if (!lower || !upper) return null
  if (lower.lengthCm === upper.lengthCm) return { L: lower.L, M: lower.M, S: lower.S }

  const t = (lengthCm - lower.lengthCm) / (upper.lengthCm - lower.lengthCm)
  return {
    L: lower.L + t * (upper.L - lower.L),
    M: lower.M + t * (upper.M - lower.M),
    S: lower.S + t * (upper.S - lower.S),
  }
}

function wflTableForSex(sex: GrowthSex): readonly WflLmsPoint[] {
  return sex === 'female' ? WFL_GIRLS_LMS : WFL_BOYS_LMS
}

/** Inclusive recumbent-length window the embedded weight-for-length tables cover. */
export function wflCoveredLengthRange(): { min: number; max: number } {
  const boysFirst = WFL_BOYS_LMS[0]
  const girlsFirst = WFL_GIRLS_LMS[0]
  const boysLast = WFL_BOYS_LMS.at(-1)
  const girlsLast = WFL_GIRLS_LMS.at(-1)
  if (!boysFirst || !girlsFirst || !boysLast || !girlsLast) {
    return { min: 0, max: -1 }
  }
  return {
    min: Math.min(boysFirst.lengthCm, girlsFirst.lengthCm),
    max: Math.max(boysLast.lengthCm, girlsLast.lengthCm),
  }
}

/** True when `lengthCm` falls in the embedded WFL length window. */
export function isWithinWflLengthRange(lengthCm: number | null): boolean {
  if (lengthCm == null || !Number.isFinite(lengthCm)) return false
  const { min, max } = wflCoveredLengthRange()
  return lengthCm >= min && lengthCm <= max
}

/**
 * Weight-for-recumbent-length z-score. `weightKg` and `lengthCm` must be > 0.
 * Sex `other`/`unknown` → `null` (no WHO table).
 */
export function weightForLengthZScore(
  weightKg: number,
  lengthCm: number,
  sex: GrowthSexInput,
): number | null {
  if (sex !== 'male' && sex !== 'female') return null
  const lms = interpolateLmsAtLength(wflTableForSex(sex), lengthCm)
  if (!lms) return null
  return lmsZScore(weightKg, lms.L, lms.M, lms.S)
}

/** Weight-for-length reference weight (kg) at SD level `z` for a recumbent length (cm). */
export function wflWeightAtZ(z: number, lengthCm: number, sex: GrowthSexInput): number | null {
  if (sex !== 'male' && sex !== 'female') return null
  const lms = interpolateLmsAtLength(wflTableForSex(sex), lengthCm)
  if (!lms) return null
  return lmsValueFromZ(z, lms.L, lms.M, lms.S)
}

/** Completed months between ISO birth date and an observation date (UTC calendar). */
export function ageInCompletedMonths(birthDate: string, onDate: string): number | null {
  const b = parseYmd(birthDate)
  const o = parseYmd(onDate)
  if (!b || !o) return null
  let months = (o.y - b.y) * 12 + (o.m - b.m)
  if (o.d < b.d) months -= 1
  return months < 0 ? null : months
}

function parseYmd(iso: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim())
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null
  return { y, m: mo, d }
}
