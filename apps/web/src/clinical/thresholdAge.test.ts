import { describe, expect, it } from 'vitest'
import { ADULT_AGE_MIN_YEARS, isPediatricAge, thresholdMatchesAge } from './thresholdAge'
import type { ThresholdDef } from './types'

const adultTa: ThresholdDef = {
  conceptCode: 'ta-systolique',
  level: 'warning',
  class: 'normal',
  rule: 'PAS ≥ 140',
  source: 'test',
  predicate: { op: '>=', value: 140 },
}

const pediatricFc: ThresholdDef = {
  conceptCode: 'frequence-cardiaque',
  level: 'warning',
  class: 'normal',
  rule: 'FC pédiatrique',
  source: 'test',
  predicate: { op: '>', value: 160 },
  ageMinYears: 0,
  ageMaxYears: 17,
}

describe('thresholdAge — age windows for signed thresholds', () => {
  it('a threshold with no window = adults only (≥ 18 years)', () => {
    expect(thresholdMatchesAge(adultTa, 30)).toBe(true)
    expect(thresholdMatchesAge(adultTa, ADULT_AGE_MIN_YEARS)).toBe(true)
    expect(thresholdMatchesAge(adultTa, 5)).toBe(false)
  })

  it('explicit paediatric threshold: 0–17 years', () => {
    expect(thresholdMatchesAge(pediatricFc, 8)).toBe(true)
    expect(thresholdMatchesAge(pediatricFc, 17)).toBe(true)
    expect(thresholdMatchesAge(pediatricFc, 18)).toBe(false)
  })

  it('unknown age: adult thresholds apply, paediatric thresholds are excluded', () => {
    expect(thresholdMatchesAge(adultTa, undefined)).toBe(true)
    expect(thresholdMatchesAge(pediatricFc, undefined)).toBe(false)
  })

  it('pregnant: a threshold with no window applies whatever the age (adolescent pregnancy)', () => {
    expect(thresholdMatchesAge(adultTa, 16, true)).toBe(true)
    expect(thresholdMatchesAge(adultTa, 13, true)).toBe(true)
    // Not known pregnant: the adult-only default holds.
    expect(thresholdMatchesAge(adultTa, 16, undefined)).toBe(false)
    expect(thresholdMatchesAge(adultTa, 16, false)).toBe(false)
  })

  it('pregnant: an explicit window is still honoured', () => {
    const explicitAdult: ThresholdDef = { ...adultTa, ageMinYears: 18 }
    expect(thresholdMatchesAge(explicitAdult, 16, true)).toBe(false)
    expect(thresholdMatchesAge(pediatricFc, 30, true)).toBe(false)
  })

  it('isPediatricAge', () => {
    expect(isPediatricAge(17)).toBe(true)
    expect(isPediatricAge(18)).toBe(false)
  })
})
