import { describe, expect, it } from 'vitest'
import {
  pregnancyHistoryAnswers,
  addDays,
  bmi,
  daysBetween,
  estimatedDueDate,
  gestationalAge,
  gpaCoherenceIssue,
  isImplausibleLmp,
  GESTATION_DAYS,
  maternalAgeYears,
} from './obstetric'
import { validateContentPack } from './registry'

describe('gestationalAge — SA + days, calendar UTC', () => {
  it('day of DDR = 0 SA + 0 j', () => {
    expect(gestationalAge('2026-01-01', '2026-01-01')).toEqual({ totalDays: 0, weeks: 0, days: 0 })
  })
  it('59 days = 8 SA + 3 j', () => {
    const ga = gestationalAge('2026-01-01', '2026-03-01')
    expect(ga).toMatchObject({ totalDays: 59, weeks: 8, days: 3 })
  })
  it('280 days = 40 SA + 0 j (WHO full term)', () => {
    expect(gestationalAge('2026-01-01', '2026-10-08')).toMatchObject({ weeks: 40, days: 0 })
  })
  it('insensitive to timezone/DST (dates with times)', () => {
    const ga = gestationalAge('2026-01-01T23:30:00Z', '2026-03-01T00:30:00Z')
    expect(ga?.totalDays).toBe(59)
  })
  it('visit before DDR → null (inconsistent)', () => {
    expect(gestationalAge('2026-03-01', '2026-01-01')).toBeNull()
  })
})

describe('estimatedDueDate — Naegele pure days', () => {
  it('DDR + 280 j (WHO default = 40 SA)', () => {
    expect(estimatedDueDate('2026-01-01')).toBe('2026-10-08')
  })
  it('DDR + 287 j (FR option = 41 SA)', () => {
    expect(estimatedDueDate('2026-01-01', GESTATION_DAYS.FRANCE_41W)).toBe('2026-10-15')
  })
})

describe('daysBetween / addDays / plausibility', () => {
  it('daysBetween signed', () => {
    expect(daysBetween('2026-01-10', '2026-01-01')).toBe(9)
    expect(daysBetween('2026-01-01', '2026-01-10')).toBe(-9)
  })
  it('addDays crosses a month boundary', () => {
    expect(addDays('2026-01-25', 10)).toBe('2026-02-04')
  })
  it('DDR too old (> 315 j) = implausible', () => {
    expect(isImplausibleLmp('2025-01-01', '2026-07-04')).toBe(true)
    expect(isImplausibleLmp('2026-01-01', '2026-07-04')).toBe(false)
  })
})

describe('bmi', () => {
  it('computes and rounds', () => {
    expect(bmi(60, 165)).toBe(22)
    expect(bmi(60, 0)).toBeNull()
  })
})

describe('gpaCoherenceIssue — GPA plausibility (parity ≤ gravidity)', () => {
  it('parity > gravidity = inconsistent', () => {
    expect(gpaCoherenceIssue(2, 3)).toBe(true)
  })
  it('parity ≤ gravidity = consistent', () => {
    expect(gpaCoherenceIssue(3, 2)).toBe(false)
    expect(gpaCoherenceIssue(3, 3)).toBe(false)
  })
  it('absent value/NaN = nothing to check (no blocking error)', () => {
    expect(gpaCoherenceIssue(undefined, 2)).toBe(false)
    expect(gpaCoherenceIssue(2, undefined)).toBe(false)
    expect(gpaCoherenceIssue(Number.NaN, Number.NaN)).toBe(false)
  })
})

describe('clinical content pack', () => {
  it('is referentially consistent (concepts/value sets/thresholds)', () => {
    expect(validateContentPack()).toEqual([])
  })
})

describe('maternalAgeYears — the domain completed-years rule', () => {
  it('counts completed years, the birthday itself included', () => {
    expect(maternalAgeYears('1990-06-15', '2026-06-14T10:00:00.000Z')).toBe(35)
    expect(maternalAgeYears('1990-06-15', '2026-06-15T10:00:00.000Z')).toBe(36)
  })

  it('reads a year-only birth date, and refuses an unreadable or future one', () => {
    expect(maternalAgeYears('1990', '2026-06-15T10:00:00.000Z')).toBe(36)
    expect(maternalAgeYears('unknown', '2026-06-15T10:00:00.000Z')).toBeNull()
    expect(maternalAgeYears('2030-01-01', '2026-06-15T10:00:00.000Z')).toBeNull()
  })
})

describe('pregnancyHistoryAnswers — what the pregnancy record already says', () => {
  it('maps G/P and the rest of the history onto the CPN concepts, omitting what is unknown', () => {
    expect(
      pregnancyHistoryAnswers({
        gravida: 3,
        para: 2,
        abortions: 0,
        livingChildren: 2,
        priorCesarean: false,
      }),
    ).toEqual({
      gestite: 3,
      parite: 2,
      avortements: 0,
      'enfants-vivants': 2,
      'antecedent-cesarienne': false,
    })
    expect(pregnancyHistoryAnswers({})).toEqual({})
  })
})
