import type {
  BmiForAgeNutrition,
  HeadCircumferenceForAgeBand,
  HeightForAgeStunting,
  WeightForAgeNutrition,
} from '@kenelafia/domain/growth'
import { S } from '@/i18n'

export type GrowthBand =
  WeightForAgeNutrition | HeightForAgeStunting | BmiForAgeNutrition | HeadCircumferenceForAgeBand

function growthNutritionLabel(n: WeightForAgeNutrition): string {
  switch (n) {
    case 'severe_acute':
      return S.growth.nutritionSevereAcute
    case 'moderate_acute':
      return S.growth.nutritionModerateAcute
    case 'normal':
      return S.growth.nutritionNormal
    case 'overweight':
      return S.growth.nutritionOverweight
  }
}

function heightStuntingLabel(n: HeightForAgeStunting): string {
  switch (n) {
    case 'severe_stunting':
      return S.growth.stuntingSevere
    case 'moderate_stunting':
      return S.growth.stuntingModerate
    case 'normal':
      return S.growth.stuntingNormal
    case 'tall':
      return S.growth.stuntingTall
  }
}

function bmiForAgeLabel(n: BmiForAgeNutrition): string {
  switch (n) {
    case 'severe_thin':
      return S.growth.bmiSevereThin
    case 'thin':
      return S.growth.bmiThin
    case 'normal':
      return S.growth.bmiNormal
    case 'overweight':
      return S.growth.bmiOverweight
    case 'obese':
      return S.growth.bmiObese
  }
}

function headCircumferenceForAgeLabel(n: HeadCircumferenceForAgeBand): string {
  switch (n) {
    case 'severe_microcephaly':
      return S.growth.headCircSevereMicrocephaly
    case 'moderate_microcephaly':
      return S.growth.headCircModerateMicrocephaly
    case 'normal':
      return S.growth.headCircNormal
    case 'macrocephaly':
      return S.growth.headCircMacrocephaly
  }
}

export function growthBmiBandLabel(band: BmiForAgeNutrition): string {
  return bmiForAgeLabel(band)
}

export function growthHeadCircBandLabel(band: HeadCircumferenceForAgeBand): string {
  return headCircumferenceForAgeLabel(band)
}

export function growthBandLabel(band: GrowthBand): string {
  switch (band) {
    case 'severe_acute':
    case 'moderate_acute':
      return growthNutritionLabel(band)
    case 'overweight':
      return growthNutritionLabel(band)
    case 'severe_stunting':
    case 'moderate_stunting':
    case 'tall':
      return heightStuntingLabel(band)
    case 'severe_thin':
    case 'thin':
    case 'obese':
      return bmiForAgeLabel(band)
    case 'severe_microcephaly':
    case 'moderate_microcephaly':
    case 'macrocephaly':
      return headCircumferenceForAgeLabel(band)
    case 'normal':
      return S.growth.nutritionNormal
  }
}

export function growthEntryAlertTone(band: GrowthBand): 'error' | 'warn' {
  return band === 'severe_acute' ||
    band === 'severe_stunting' ||
    band === 'severe_thin' ||
    band === 'severe_microcephaly'
    ? 'error'
    : 'warn'
}
