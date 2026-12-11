import { describe, expect, it } from 'vitest'
import {
  lmsZScore,
  lmsValueFromZ,
  weightForAgeZScore,
  wfaWeightAtZ,
  ageInCompletedMonths,
  exactLms,
  wfaCoveredMonthRange,
  isWithinWfaAgeRange,
  WFA_BOYS_LMS,
  WFA_GIRLS_LMS,
  LHFA_BOYS_LMS,
  LHFA_GIRLS_LMS,
  heightForAgeZScore,
  hfaLengthAtZ,
  classifyHeightForAge,
  classifyWeightForAge,
  isWithinHfaAgeRange,
  hfaCoveredMonthRange,
  WFL_BOYS_LMS,
  WFL_GIRLS_LMS,
  weightForLengthZScore,
  wflWeightAtZ,
  classifyWeightForLength,
  isWithinWflLengthRange,
  wflCoveredLengthRange,
  interpolateLmsAtLength,
  BMFA_BOYS_LMS,
  BMFA_GIRLS_LMS,
  bmiForAgeZScore,
  bmfaBmiAtZ,
  classifyBmiForAge,
  isWithinBmfaAgeRange,
  bmfaCoveredMonthRange,
  HCFA_BOYS_LMS,
  HCFA_GIRLS_LMS,
  headCircumferenceForAgeZScore,
  hcfaHeadCircumferenceAtZ,
  classifyHeadCircumferenceForAge,
  isWithinHcfaAgeRange,
  hcfaCoveredMonthRange,
} from './growth'

/** Synthetic LMS row — not a published growth standard. */
const SYNTHETIC = { L: 0.3, M: 10, S: 0.1 }

describe('lmsZScore', () => {
  it('returns ~0 when y equals the median M', () => {
    const z = lmsZScore(SYNTHETIC.M, SYNTHETIC.L, SYNTHETIC.M, SYNTHETIC.S)
    expect(z).not.toBeNull()
    expect(Math.abs(z!)).toBeLessThan(1e-9)
  })

  it('returns null for non-positive measurement', () => {
    expect(lmsZScore(0, SYNTHETIC.L, SYNTHETIC.M, SYNTHETIC.S)).toBeNull()
    expect(lmsZScore(-1, SYNTHETIC.L, SYNTHETIC.M, SYNTHETIC.S)).toBeNull()
  })
})

describe('lmsValueFromZ', () => {
  it('round-trips with lmsZScore on a synthetic row', () => {
    for (const z of [-3, -2, 0, 2, 3]) {
      const y = lmsValueFromZ(z, SYNTHETIC.L, SYNTHETIC.M, SYNTHETIC.S)
      expect(y, `z=${z}`).not.toBeNull()
      const back = lmsZScore(y!, SYNTHETIC.L, SYNTHETIC.M, SYNTHETIC.S)
      expect(back, `z=${z}`).not.toBeNull()
      expect(back!).toBeCloseTo(z, 5)
    }
  })

  it('returns null when the inverse would not be a positive measurement', () => {
    expect(lmsValueFromZ(-50, SYNTHETIC.L, SYNTHETIC.M, SYNTHETIC.S)).toBeNull()
  })
})

describe('shipped growth tables', () => {
  const ageTables = [
    WFA_BOYS_LMS,
    WFA_GIRLS_LMS,
    LHFA_BOYS_LMS,
    LHFA_GIRLS_LMS,
    BMFA_BOYS_LMS,
    BMFA_GIRLS_LMS,
    HCFA_BOYS_LMS,
    HCFA_GIRLS_LMS,
  ]
  const lengthTables = [WFL_BOYS_LMS, WFL_GIRLS_LMS]

  it('ship no reference rows', () => {
    for (const table of [...ageTables, ...lengthTables]) {
      expect(table).toEqual([])
    }
  })

  it('cover no age and no length, so a z-score cannot be invented', () => {
    expect(wfaCoveredMonthRange()).toEqual({ min: 0, max: -1 })
    expect(hfaCoveredMonthRange()).toEqual({ min: 0, max: -1 })
    expect(bmfaCoveredMonthRange()).toEqual({ min: 0, max: -1 })
    expect(hcfaCoveredMonthRange()).toEqual({ min: 0, max: -1 })
    expect(wflCoveredLengthRange()).toEqual({ min: 0, max: -1 })
    for (const months of [0, 6, 24, 36, 60]) {
      expect(isWithinWfaAgeRange(months)).toBe(false)
      expect(isWithinHfaAgeRange(months)).toBe(false)
      expect(isWithinBmfaAgeRange(months)).toBe(false)
      expect(isWithinHcfaAgeRange(months)).toBe(false)
    }
    expect(isWithinWflLengthRange(65)).toBe(false)
    expect(isWithinWfaAgeRange(null)).toBe(false)
    expect(isWithinWflLengthRange(null)).toBe(false)

    expect(weightForAgeZScore(3.3, 0, 'male')).toBeNull()
    expect(heightForAgeZScore(50, 0, 'female')).toBeNull()
    expect(bmiForAgeZScore(15, 6, 'male')).toBeNull()
    expect(headCircumferenceForAgeZScore(35, 0, 'female')).toBeNull()
    expect(weightForLengthZScore(7, 65, 'male')).toBeNull()
    expect(wfaWeightAtZ(0, 0, 'male')).toBeNull()
    expect(hfaLengthAtZ(0, 0, 'male')).toBeNull()
    expect(bmfaBmiAtZ(0, 6, 'male')).toBeNull()
    expect(hcfaHeadCircumferenceAtZ(0, 0, 'male')).toBeNull()
    expect(wflWeightAtZ(0, 65, 'male')).toBeNull()
  })
})

describe('exactLms', () => {
  const table = [
    { month: 0, ...SYNTHETIC },
    { month: 6, L: 0.2, M: 12, S: 0.1 },
  ]

  it('returns only an exact completed month', () => {
    expect(exactLms(table, 6)?.month).toBe(6)
    expect(exactLms(table, 6.5)).toBeNull()
    expect(exactLms(table, 7)).toBeNull()
    expect(exactLms([], 0)).toBeNull()
  })
})

describe('interpolateLmsAtLength', () => {
  const table = [
    { lengthCm: 50, L: 0, M: 4, S: 0.1 },
    { lengthCm: 51, L: 0, M: 6, S: 0.1 },
  ]

  it('returns the exact row and the midpoint between rows', () => {
    expect(interpolateLmsAtLength(table, 50)).toEqual({ L: 0, M: 4, S: 0.1 })
    expect(interpolateLmsAtLength(table, 50.5)?.M).toBeCloseTo(5, 6)
    expect(interpolateLmsAtLength(table, 49)).toBeNull()
    expect(interpolateLmsAtLength([], 50)).toBeNull()
  })
})

describe('classifyWeightForAge', () => {
  it('maps screening bands at the usual cutoffs', () => {
    expect(classifyWeightForAge(-3.01)).toBe('severe_acute')
    expect(classifyWeightForAge(-3)).toBe('moderate_acute')
    expect(classifyWeightForAge(-2.01)).toBe('moderate_acute')
    expect(classifyWeightForAge(-2)).toBe('normal')
    expect(classifyWeightForAge(0)).toBe('normal')
    expect(classifyWeightForAge(2)).toBe('normal')
    expect(classifyWeightForAge(2.01)).toBe('overweight')
  })

  it('returns null for non-finite z', () => {
    expect(classifyWeightForAge(Number.NaN)).toBeNull()
    expect(classifyWeightForAge(Number.POSITIVE_INFINITY)).toBeNull()
  })
})

describe('classifyHeightForAge', () => {
  it('maps stunting bands at the usual cutoffs', () => {
    expect(classifyHeightForAge(-3.01)).toBe('severe_stunting')
    expect(classifyHeightForAge(-2)).toBe('normal')
    expect(classifyHeightForAge(2.01)).toBe('tall')
  })
})

describe('classifyWeightForLength', () => {
  it('reuses the same acute-malnutrition bands as weight-for-age', () => {
    expect(classifyWeightForLength(-3.01)).toBe('severe_acute')
    expect(classifyWeightForLength(-2.5)).toBe('moderate_acute')
    expect(classifyWeightForLength(0)).toBe('normal')
    expect(classifyWeightForLength(2.5)).toBe('overweight')
  })
})

describe('classifyBmiForAge', () => {
  it('maps thinness and obesity bands at the usual cutoffs', () => {
    expect(classifyBmiForAge(-3.01)).toBe('severe_thin')
    expect(classifyBmiForAge(-2.5)).toBe('thin')
    expect(classifyBmiForAge(0)).toBe('normal')
    expect(classifyBmiForAge(2.5)).toBe('overweight')
    expect(classifyBmiForAge(3.01)).toBe('obese')
  })
})

describe('classifyHeadCircumferenceForAge', () => {
  it('maps microcephaly and macrocephaly bands at the usual cutoffs', () => {
    expect(classifyHeadCircumferenceForAge(-3.01)).toBe('severe_microcephaly')
    expect(classifyHeadCircumferenceForAge(-2.5)).toBe('moderate_microcephaly')
    expect(classifyHeadCircumferenceForAge(0)).toBe('normal')
    expect(classifyHeadCircumferenceForAge(2.01)).toBe('macrocephaly')
  })
})

describe('ageInCompletedMonths', () => {
  it('counts completed months', () => {
    expect(ageInCompletedMonths('2024-01-15', '2024-07-14')).toBe(5)
    expect(ageInCompletedMonths('2024-01-15', '2024-07-15')).toBe(6)
  })
})
