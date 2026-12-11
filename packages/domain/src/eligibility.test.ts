import { describe, expect, it } from 'vitest'
import { isEligible, type Eligibility } from './programs'

/** Ages are completed years; every unknown fact offers rather than hides. */
const AT = new Date('2026-10-14T09:00:00.000Z')
const PREGNANCY: Eligibility = { sex: 'female', minAgeYears: 10, maxAgeYears: 55 }

describe('isEligible', () => {
  it('no eligibility: offered to everyone', () => {
    expect(isEligible(undefined, { gender: 'male', birthDate: '1980-06-30' }, AT)).toBe(true)
  })

  it('a patient recorded with the other sex is not offered it', () => {
    expect(isEligible(PREGNANCY, { gender: 'male', birthDate: '1990-01-01' }, AT)).toBe(false)
    expect(isEligible(PREGNANCY, { gender: 'female', birthDate: '1990-01-01' }, AT)).toBe(true)
  })

  it('an unknown or other sex never hides care', () => {
    expect(isEligible(PREGNANCY, { gender: 'unknown', birthDate: '1990-01-01' }, AT)).toBe(true)
    expect(isEligible(PREGNANCY, { gender: 'other', birthDate: '1990-01-01' }, AT)).toBe(true)
    expect(isEligible(PREGNANCY, { birthDate: '1990-01-01' }, AT)).toBe(true)
  })

  it('the age window is inclusive at both ends, in completed years', () => {
    // Inclusive bounds: 10th birthday on AT; 55 until eve of 56th.
    expect(isEligible(PREGNANCY, { gender: 'female', birthDate: '2016-10-14' }, AT)).toBe(true)
    expect(isEligible(PREGNANCY, { gender: 'female', birthDate: '2016-10-15' }, AT)).toBe(false)
    expect(isEligible(PREGNANCY, { gender: 'female', birthDate: '1970-10-15' }, AT)).toBe(true)
    expect(isEligible(PREGNANCY, { gender: 'female', birthDate: '1970-10-14' }, AT)).toBe(false)
  })

  it('an unknown or unreadable birth date does not hide it', () => {
    expect(isEligible({ maxAgeYears: 17 }, { gender: 'male' }, AT)).toBe(true)
    expect(isEligible({ maxAgeYears: 17 }, { gender: 'male', birthDate: 'unknown' }, AT)).toBe(true)
  })
})
