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
  type BmiForAgeNutrition,
  type HeadCircumferenceForAgeBand,
  type HeightForAgeStunting,
  type WeightForAgeNutrition,
  type WeightForLengthNutrition,
} from '@kenelafia/domain/growth'
import { ageYears } from '@kenelafia/domain/birthDate'
import { bmi } from './obstetric'
import { isPediatricAge } from './thresholdAge'

export type GrowthEntryAlert =
  | { readonly kind: 'weight'; readonly z: number; readonly nutrition: WeightForAgeNutrition }
  | { readonly kind: 'height'; readonly z: number; readonly stunting: HeightForAgeStunting }
  | {
      readonly kind: 'weight-length'
      readonly z: number
      readonly nutrition: WeightForLengthNutrition
    }
  | { readonly kind: 'bmi'; readonly z: number; readonly nutrition: BmiForAgeNutrition }
  | {
      readonly kind: 'head-circumference'
      readonly z: number
      readonly band: HeadCircumferenceForAgeBand
    }

function entryAlertForMetric<TBand extends string>(
  value: unknown,
  patient: { birthDate?: string | null; gender?: string | null },
  atIso: string,
  isInRange: (months: number | null) => boolean,
  zScore: (value: number, months: number, sex: 'male' | 'female') => number | null,
  classify: (z: number) => TBand | null,
  isAbnormal: (band: TBand) => boolean,
): { z: number; band: TBand } | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) return null
  if (!patient.birthDate) return null

  const at = new Date(atIso)
  if (Number.isNaN(at.getTime())) return null
  if (!isPediatricAge(ageYears(patient.birthDate, at))) return null

  const sex = patient.gender === 'male' || patient.gender === 'female' ? patient.gender : null
  if (!sex) return null

  const months = ageInCompletedMonths(patient.birthDate, atIso.slice(0, 10))
  if (months == null || !isInRange(months)) return null

  const z = zScore(value, months, sex)
  if (z == null) return null
  const band = classify(z)
  if (band == null || !isAbnormal(band)) return null
  return { z, band }
}

function entryAlertForWeightLength(
  weightKg: unknown,
  lengthCm: unknown,
  patient: { birthDate?: string | null; gender?: string | null },
  atIso: string,
): { z: number; band: WeightForLengthNutrition } | null {
  if (typeof weightKg !== 'number' || !Number.isFinite(weightKg) || !(weightKg > 0)) return null
  if (typeof lengthCm !== 'number' || !Number.isFinite(lengthCm) || !(lengthCm > 0)) return null
  if (!patient.birthDate) return null

  const at = new Date(atIso)
  if (Number.isNaN(at.getTime())) return null
  if (!isPediatricAge(ageYears(patient.birthDate, at))) return null

  const sex = patient.gender === 'male' || patient.gender === 'female' ? patient.gender : null
  if (!sex) return null
  if (!isWithinWflLengthRange(lengthCm)) return null

  const z = weightForLengthZScore(weightKg, lengthCm, sex)
  if (z == null) return null
  const band = classifyWeightForLength(z)
  if (band == null || band === 'normal') return null
  return { z, band }
}

function resolveEntryBmi(values: Record<string, unknown>): number | null {
  if (typeof values.imc === 'number' && Number.isFinite(values.imc) && values.imc > 0) {
    return values.imc
  }
  const weight = values.poids
  const height = values.taille
  if (typeof weight === 'number' && typeof height === 'number') {
    return bmi(weight, height)
  }
  return null
}

/** Non-normal WHO growth findings at data-entry time (before save). */
export function growthEntryAlerts(
  values: Record<string, unknown>,
  patient: { birthDate?: string | null; gender?: string | null },
  atIso: string,
): GrowthEntryAlert[] {
  const alerts: GrowthEntryAlert[] = []

  const weight = entryAlertForMetric(
    values.poids,
    patient,
    atIso,
    isWithinWfaAgeRange,
    weightForAgeZScore,
    classifyWeightForAge,
    (band) => band !== 'normal',
  )
  if (weight) alerts.push({ kind: 'weight', z: weight.z, nutrition: weight.band })

  const height = entryAlertForMetric(
    values.taille,
    patient,
    atIso,
    isWithinHfaAgeRange,
    heightForAgeZScore,
    classifyHeightForAge,
    (band) => band !== 'normal',
  )
  if (height) alerts.push({ kind: 'height', z: height.z, stunting: height.band })

  const weightLength = entryAlertForWeightLength(values.poids, values.taille, patient, atIso)
  if (weightLength) {
    alerts.push({
      kind: 'weight-length',
      z: weightLength.z,
      nutrition: weightLength.band,
    })
  }

  const bmiAlert = entryAlertForMetric(
    resolveEntryBmi(values),
    patient,
    atIso,
    isWithinBmfaAgeRange,
    bmiForAgeZScore,
    classifyBmiForAge,
    (band) => band !== 'normal',
  )
  if (bmiAlert) alerts.push({ kind: 'bmi', z: bmiAlert.z, nutrition: bmiAlert.band })

  const headCirc = entryAlertForMetric(
    values['perimetre-cranien'],
    patient,
    atIso,
    isWithinHcfaAgeRange,
    headCircumferenceForAgeZScore,
    classifyHeadCircumferenceForAge,
    (band) => band !== 'normal',
  )
  if (headCirc) {
    alerts.push({ kind: 'head-circumference', z: headCirc.z, band: headCirc.band })
  }

  return alerts
}
