import {
  ageInCompletedMonths,
  classifyBmiForAge,
  classifyHeadCircumferenceForAge,
  classifyHeightForAge,
  classifyWeightForAge,
  classifyWeightForLength,
  bmiForAgeZScore,
  headCircumferenceForAgeZScore,
  heightForAgeZScore,
  isWithinBmfaAgeRange,
  isWithinHcfaAgeRange,
  isWithinHfaAgeRange,
  isWithinWfaAgeRange,
  isWithinWflLengthRange,
  weightForAgeZScore,
  weightForLengthZScore,
} from '@kenelafia/domain/growth'
import type {
  BmiForAgeNutrition,
  HeadCircumferenceForAgeBand,
  HeightForAgeStunting,
  WeightForAgeNutrition,
  WeightForLengthNutrition,
} from '@kenelafia/domain/growth'
import { isVitalSeries, type PatientVitalChart } from './vitalsSeries'

type GrowthMetricDisplay<TBand extends string> =
  | { readonly kind: 'score'; readonly z: number; readonly band: TBand }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'none' }

export type WeightForAgeDisplay =
  | { readonly kind: 'score'; readonly z: number; readonly nutrition: WeightForAgeNutrition }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'none' }

export type HeightForAgeDisplay =
  | { readonly kind: 'score'; readonly z: number; readonly stunting: HeightForAgeStunting }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'none' }

export type WeightForLengthDisplay =
  | { readonly kind: 'score'; readonly z: number; readonly nutrition: WeightForLengthNutrition }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'none' }

export type BmiForAgeDisplay =
  | { readonly kind: 'score'; readonly z: number; readonly nutrition: BmiForAgeNutrition }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'none' }

export type HeadCircumferenceForAgeDisplay =
  | { readonly kind: 'score'; readonly z: number; readonly band: HeadCircumferenceForAgeBand }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'none' }

const WEIGHT_CONCEPT_CODE = 'poids'
const HEIGHT_CONCEPT_CODE = 'taille'
const BMI_CONCEPT_CODE = 'imc'
const HEAD_CIRCUMFERENCE_CONCEPT_CODE = 'perimetre-cranien'

function lastPairedWeightLength(
  series: readonly PatientVitalChart[] | null,
): { readonly weightKg: number; readonly lengthCm: number } | null {
  if (!series) return null
  const weight = series.find((s) => isVitalSeries(s) && s.conceptCode === WEIGHT_CONCEPT_CODE)
  const height = series.find((s) => isVitalSeries(s) && s.conceptCode === HEIGHT_CONCEPT_CODE)
  if (!weight || !height || !isVitalSeries(weight) || !isVitalSeries(height)) return null

  const heightByDate = new Map(height.points.map((p) => [p.date, p.value]))
  for (let i = weight.points.length - 1; i >= 0; i--) {
    const point = weight.points[i]
    if (!point) continue
    const lengthCm = heightByDate.get(point.date)
    if (lengthCm != null && lengthCm > 0 && point.value > 0) {
      return { weightKg: point.value, lengthCm }
    }
  }
  return null
}

function metricDisplay<TBand extends string>(
  series: readonly PatientVitalChart[] | null,
  patient: { birthDate?: string | null; gender?: string | null },
  conceptCode: string,
  isInRange: (months: number | null) => boolean,
  zScore: (value: number, months: number, sex: 'male' | 'female' | 'unknown') => number | null,
  classify: (z: number) => TBand | null,
): GrowthMetricDisplay<TBand> {
  if (!series || !patient.birthDate) return { kind: 'none' }

  const vital = series.find((s) => isVitalSeries(s) && s.conceptCode === conceptCode)
  if (!vital || !isVitalSeries(vital) || vital.points.length === 0) return { kind: 'none' }

  const last = vital.points.at(-1)
  if (!last) return { kind: 'none' }
  const months = ageInCompletedMonths(patient.birthDate, last.date)
  if (months == null || !isInRange(months)) return { kind: 'none' }

  const sex = patient.gender === 'male' || patient.gender === 'female' ? patient.gender : 'unknown'
  const z = zScore(last.value, months, sex)
  if (z == null) return { kind: 'unavailable' }
  const band = classify(z)
  if (band == null) return { kind: 'unavailable' }
  return { kind: 'score', z, band }
}

export function weightForAgeDisplay(
  series: readonly PatientVitalChart[] | null,
  patient: { birthDate?: string | null; gender?: string | null },
): WeightForAgeDisplay {
  const display = metricDisplay(
    series,
    patient,
    WEIGHT_CONCEPT_CODE,
    isWithinWfaAgeRange,
    weightForAgeZScore,
    classifyWeightForAge,
  )
  if (display.kind !== 'score') return display
  return { kind: 'score', z: display.z, nutrition: display.band }
}

export function heightForAgeDisplay(
  series: readonly PatientVitalChart[] | null,
  patient: { birthDate?: string | null; gender?: string | null },
): HeightForAgeDisplay {
  const display = metricDisplay(
    series,
    patient,
    HEIGHT_CONCEPT_CODE,
    isWithinHfaAgeRange,
    heightForAgeZScore,
    classifyHeightForAge,
  )
  if (display.kind !== 'score') return display
  return { kind: 'score', z: display.z, stunting: display.band }
}

export function weightForLengthDisplay(
  series: readonly PatientVitalChart[] | null,
  patient: { gender?: string | null },
): WeightForLengthDisplay {
  const paired = lastPairedWeightLength(series)
  if (!paired) return { kind: 'none' }
  if (!isWithinWflLengthRange(paired.lengthCm)) return { kind: 'none' }

  const sex = patient.gender === 'male' || patient.gender === 'female' ? patient.gender : 'unknown'
  const z = weightForLengthZScore(paired.weightKg, paired.lengthCm, sex)
  if (z == null) return { kind: 'unavailable' }
  const nutrition = classifyWeightForLength(z)
  if (nutrition == null) return { kind: 'unavailable' }
  return { kind: 'score', z, nutrition }
}

export function bmiForAgeDisplay(
  series: readonly PatientVitalChart[] | null,
  patient: { birthDate?: string | null; gender?: string | null },
): BmiForAgeDisplay {
  const display = metricDisplay(
    series,
    patient,
    BMI_CONCEPT_CODE,
    isWithinBmfaAgeRange,
    bmiForAgeZScore,
    classifyBmiForAge,
  )
  if (display.kind !== 'score') return display
  return { kind: 'score', z: display.z, nutrition: display.band }
}

export function headCircumferenceForAgeDisplay(
  series: readonly PatientVitalChart[] | null,
  patient: { birthDate?: string | null; gender?: string | null },
): HeadCircumferenceForAgeDisplay {
  const display = metricDisplay(
    series,
    patient,
    HEAD_CIRCUMFERENCE_CONCEPT_CODE,
    isWithinHcfaAgeRange,
    headCircumferenceForAgeZScore,
    classifyHeadCircumferenceForAge,
  )
  if (display.kind !== 'score') return display
  return { kind: 'score', z: display.z, band: display.band }
}
