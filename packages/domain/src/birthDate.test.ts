import { describe, expect, it } from 'vitest'
import { ageYears, canonicalizeBirthDate, isPlausibleAge, isPlausibleYear } from './birthDate'

const TODAY = new Date('2026-07-04T10:00:00Z')

describe('canonicalizeBirthDate — variable precision', () => {
  it('exact date: kept as-is, not flagged as estimated', () => {
    const r = canonicalizeBirthDate({ precision: 'day', date: '1994-05-02' }, TODAY)
    expect(r).toMatchObject({
      birthDate: '1994-05-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    })
    expect(r.birthDateRaw).toBeUndefined()
  })

  it('month + year: 1st of the month, estimated, raw trace kept', () => {
    const r = canonicalizeBirthDate({ precision: 'month', year: 1994, month: 5 }, TODAY)
    expect(r.birthDate).toBe('1994-05-01')
    expect(r.birthDateEstimated).toBe(true)
    expect(r.birthDateRaw).toBe('05/1994')
  })

  it('year only: 1 July (mid-year)', () => {
    const r = canonicalizeBirthDate({ precision: 'year', year: 1990 }, TODAY)
    expect(r.birthDate).toBe('1990-07-01')
    expect(r.birthDateRaw).toBe('1990')
  })

  it('estimated age: the age is exactly N today', () => {
    const r = canonicalizeBirthDate({ precision: 'estimated-age', age: 28 }, TODAY)
    expect(r.estimatedAgeYears).toBe(28)
    expect(ageYears(r.birthDate, TODAY)).toBe(28)
    expect(r.birthDateRaw).toBe('~28 ans')
  })

  it('estimated age on a 29 February: clamps the day to the target year (never an impossible date)', () => {
    const leapDay = new Date('2024-02-29T10:00:00Z')
    const r = canonicalizeBirthDate({ precision: 'estimated-age', age: 30 }, leapDay)
    expect(r.birthDate).toBe('1994-02-28') // 1994 is not a leap year → 28
    expect(new Date(`${r.birthDate}T00:00:00Z`).getUTCDate()).toBe(28) // real date, no overflow
  })
})

describe('ageYears — completed years, UTC', () => {
  it('birthday already passed this year', () => {
    expect(ageYears('1994-05-02', TODAY)).toBe(32)
  })
  it('birthday not yet passed', () => {
    expect(ageYears('1994-12-25', TODAY)).toBe(31)
  })
})

describe('input plausibility (not a clinical rule)', () => {
  it('year bounds', () => {
    expect(isPlausibleYear(1990, TODAY)).toBe(true)
    expect(isPlausibleYear(1850, TODAY)).toBe(false)
    expect(isPlausibleYear(2027, TODAY)).toBe(false)
  })
  it('age bounds', () => {
    expect(isPlausibleAge(28)).toBe(true)
    expect(isPlausibleAge(-1)).toBe(false)
    expect(isPlausibleAge(200)).toBe(false)
  })
})
