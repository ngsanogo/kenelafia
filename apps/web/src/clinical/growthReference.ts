import {
  ageInCompletedMonths,
  GROWTH_SD_LEVELS,
  bmfaBmiAtZ,
  hcfaHeadCircumferenceAtZ,
  hfaLengthAtZ,
  wfaWeightAtZ,
  wflWeightAtZ,
  type GrowthSex,
} from '@kenelafia/domain/growth'

/** Reference curve at fixed z (−3…+3); empty when LMS tables are not bundled. */
export interface GrowthReferenceCurve {
  readonly z: number
  readonly points: readonly { date: string; x: number; value: number }[]
}

function lmsReferenceCurves(
  birthDate: string,
  anchors: readonly { date: string; x: number }[],
  sex: GrowthSex,
  valueAtZ: (z: number, ageMonths: number, sex: GrowthSex) => number | null,
): GrowthReferenceCurve[] {
  const byZ = new Map<number, { date: string; x: number; value: number }[]>()
  for (const z of GROWTH_SD_LEVELS) byZ.set(z, [])

  for (const anchor of anchors) {
    const months = ageInCompletedMonths(birthDate, anchor.date)
    if (months == null) continue
    for (const z of GROWTH_SD_LEVELS) {
      const value = valueAtZ(z, months, sex)
      if (value == null) continue
      byZ.get(z)!.push({ date: anchor.date, x: anchor.x, value })
    }
  }

  return GROWTH_SD_LEVELS.map((z) => ({ z, points: byZ.get(z)! })).filter((c) => c.points.length >= 2)
}

export function weightForAgeReferenceCurves(
  birthDate: string,
  anchors: readonly { date: string; x: number }[],
  sex: GrowthSex,
): GrowthReferenceCurve[] {
  return lmsReferenceCurves(birthDate, anchors, sex, wfaWeightAtZ)
}

export function heightForAgeReferenceCurves(
  birthDate: string,
  anchors: readonly { date: string; x: number }[],
  sex: GrowthSex,
): GrowthReferenceCurve[] {
  return lmsReferenceCurves(birthDate, anchors, sex, hfaLengthAtZ)
}

/**
 * Weight-for-length curves at standard SD levels; each anchor needs paired length on the same date.
 */
export function weightForLengthReferenceCurves(
  anchors: readonly { date: string; x: number }[],
  lengthByDate: ReadonlyMap<string, number>,
  sex: GrowthSex,
): GrowthReferenceCurve[] {
  const byZ = new Map<number, { date: string; x: number; value: number }[]>()
  for (const z of GROWTH_SD_LEVELS) byZ.set(z, [])

  for (const anchor of anchors) {
    const lengthCm = lengthByDate.get(anchor.date)
    if (lengthCm == null) continue
    for (const z of GROWTH_SD_LEVELS) {
      const value = wflWeightAtZ(z, lengthCm, sex)
      if (value == null) continue
      byZ.get(z)!.push({ date: anchor.date, x: anchor.x, value })
    }
  }

  return GROWTH_SD_LEVELS.map((z) => ({ z, points: byZ.get(z)! })).filter((c) => c.points.length >= 2)
}

export function bmiForAgeReferenceCurves(
  birthDate: string,
  anchors: readonly { date: string; x: number }[],
  sex: GrowthSex,
): GrowthReferenceCurve[] {
  return lmsReferenceCurves(birthDate, anchors, sex, bmfaBmiAtZ)
}

export function headCircumferenceForAgeReferenceCurves(
  birthDate: string,
  anchors: readonly { date: string; x: number }[],
  sex: GrowthSex,
): GrowthReferenceCurve[] {
  return lmsReferenceCurves(birthDate, anchors, sex, hcfaHeadCircumferenceAtZ)
}
