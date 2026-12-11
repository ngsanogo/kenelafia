import { describe, expect, it } from 'vitest'
import {
  evaluateMotherLink,
  maternalAgeAtChildBirth,
  MAX_MATERNAL_AGE_AT_BIRTH_YEARS,
  MIN_MATERNAL_AGE_AT_BIRTH_YEARS,
  type MotherLinkPatient,
} from './motherLink'

function person(
  id: string,
  over: Partial<MotherLinkPatient> & Pick<MotherLinkPatient, 'gender' | 'birthDate'>,
): MotherLinkPatient {
  return { id, ...over }
}

describe('maternalAgeAtChildBirth', () => {
  it('counts completed years on the child birth day', () => {
    expect(maternalAgeAtChildBirth('1990-06-15', '2010-06-14')).toBe(19)
    expect(maternalAgeAtChildBirth('1990-06-15', '2010-06-15')).toBe(20)
  })
})

describe('evaluateMotherLink', () => {
  const child = person('child', { gender: 'male', birthDate: '1926-01-01' })

  it('refuses a missing mother', () => {
    expect(evaluateMotherLink(child, null)).toEqual({ ok: false, reason: 'not-found' })
    expect(evaluateMotherLink(child, undefined)).toEqual({ ok: false, reason: 'not-found' })
  })

  it('refuses a self-link', () => {
    expect(evaluateMotherLink(child, child)).toEqual({ ok: false, reason: 'self' })
  })

  it('refuses a male mother — the reported 7-year-old boy case', () => {
    const boy = person('boy', { gender: 'male', birthDate: '2019-01-01' })
    expect(evaluateMotherLink(child, boy)).toEqual({ ok: false, reason: 'gender-male' })
  })

  it('refuses when the mother is born on or after the child', () => {
    const younger = person('m', { gender: 'female', birthDate: '2000-01-01' })
    expect(evaluateMotherLink(child, younger)).toEqual({
      ok: false,
      reason: 'born-after-child',
    })
    const sameDay = person('m2', { gender: 'female', birthDate: '1926-01-01' })
    expect(evaluateMotherLink(child, sameDay)).toEqual({
      ok: false,
      reason: 'born-after-child',
    })
  })

  it('refuses maternal age below the administrative minimum at birth', () => {
    // Child born when mother was 11.
    const youngMum = person('m', { gender: 'female', birthDate: '2010-01-01' })
    const infant = person('c', { gender: 'female', birthDate: '2021-01-01' })
    expect(maternalAgeAtChildBirth(youngMum.birthDate, infant.birthDate)).toBe(
      MIN_MATERNAL_AGE_AT_BIRTH_YEARS - 1,
    )
    expect(evaluateMotherLink(infant, youngMum)).toEqual({
      ok: false,
      reason: 'too-young-at-birth',
    })
  })

  it('refuses maternal age above the administrative maximum at birth', () => {
    const oldMum = person('m', { gender: 'female', birthDate: '1940-01-01' })
    const lateChild = person('c', {
      gender: 'female',
      birthDate: `${1940 + MAX_MATERNAL_AGE_AT_BIRTH_YEARS + 1}-01-01`,
    })
    expect(evaluateMotherLink(lateChild, oldMum)).toEqual({
      ok: false,
      reason: 'too-old-at-birth',
    })
  })

  it('accepts a plausible female mother and warns on non-female non-male gender', () => {
    const mum = person('m', { gender: 'female', birthDate: '1990-01-01' })
    const kid = person('c', { gender: 'female', birthDate: '2015-01-01' })
    expect(evaluateMotherLink(kid, mum)).toEqual({ ok: true, warnings: [] })

    const unknown = person('u', { gender: 'unknown', birthDate: '1990-01-01' })
    expect(evaluateMotherLink(kid, unknown)).toEqual({
      ok: true,
      warnings: ['gender-not-female'],
    })

    const other = person('o', { gender: 'other', birthDate: '1990-01-01' })
    expect(evaluateMotherLink(kid, other)).toEqual({
      ok: true,
      warnings: ['gender-not-female'],
    })
  })

  it('skips chronology when either birth date is missing (incomplete field data)', () => {
    const mum = person('m', { gender: 'female', birthDate: '' })
    const kid = person('c', { gender: 'female', birthDate: '2015-01-01' })
    expect(evaluateMotherLink(kid, mum)).toEqual({ ok: true, warnings: [] })

    const mum2 = person('m2', { gender: 'female', birthDate: '1990-01-01' })
    const kid2 = person('c2', { gender: 'female', birthDate: '' })
    expect(evaluateMotherLink(kid2, mum2)).toEqual({ ok: true, warnings: [] })
  })

  it('accepts the edge ages exactly at the bounds', () => {
    const atMin = person('m', { gender: 'female', birthDate: '2000-01-01' })
    const childAtMin = person('c', {
      gender: 'female',
      birthDate: `${2000 + MIN_MATERNAL_AGE_AT_BIRTH_YEARS}-01-01`,
    })
    expect(evaluateMotherLink(childAtMin, atMin)).toEqual({ ok: true, warnings: [] })

    const atMax = person('m2', { gender: 'female', birthDate: '1940-01-01' })
    const childAtMax = person('c2', {
      gender: 'female',
      birthDate: `${1940 + MAX_MATERNAL_AGE_AT_BIRTH_YEARS}-01-01`,
    })
    expect(evaluateMotherLink(childAtMax, atMax)).toEqual({ ok: true, warnings: [] })
  })
})
