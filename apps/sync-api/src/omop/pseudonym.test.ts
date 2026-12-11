import { afterEach, describe, expect, it } from 'vitest'
import {
  MAX_SHIFT_DAYS,
  OmopPseudonymKeyError,
  requireOmopPseudonymSecret,
  shiftedDay,
  sitePseudonymiser,
} from './pseudonym.js'

const SECRET = 'test-omop-pseudonym-secret-with-32-characters'

describe('sitePseudonymiser', () => {
  it('is stable for one key and one site, and unrelated across sites and keys', () => {
    const a = sitePseudonymiser(SECRET, 'site-a')
    expect(a.person('p')).toBe(sitePseudonymiser(SECRET, 'site-a').person('p'))
    expect(a.person('p')).not.toBe(sitePseudonymiser(SECRET, 'site-b').person('p'))
    expect(a.person('p')).not.toBe(sitePseudonymiser(`${SECRET}x`, 'site-a').person('p'))
    // Domains are separated: a visit id equal to a patient id does not give the same token.
    expect(a.visit('p').slice(4)).not.toBe(a.person('p').slice(4))
  })

  it('writes 120 bits as grouped Crockford base32 under a domain prefix', () => {
    const a = sitePseudonymiser(SECRET, 'site-a')
    expect(a.person('p')).toMatch(/^PSN-[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/)
    expect(a.visit('v')).toMatch(/^VIS-/)
    // Fits OMOP's varchar(50) source-value columns.
    expect(a.person('p').length).toBeLessThanOrEqual(50)
  })

  it('shifts each patient by 1 to 365 days, and spreads the shifts', () => {
    const a = sitePseudonymiser(SECRET, 'site-a')
    const shifts = Array.from({ length: 2000 }, (_, i) => a.shiftDays(`patient-${i}`))
    expect(Math.min(...shifts)).toBeGreaterThanOrEqual(1)
    expect(Math.max(...shifts)).toBeLessThanOrEqual(MAX_SHIFT_DAYS)
    expect(new Set(shifts).size).toBeGreaterThan(300)
  })
})

describe('shiftedDay', () => {
  it('moves the day into the past and drops the time', () => {
    expect(shiftedDay('2026-03-01T23:59:00.000Z', 1)).toBe('2026-02-28')
    expect(shiftedDay('2024-03-01', 1)).toBe('2024-02-29')
    expect(shiftedDay('2026-01-01', 365)).toBe('2025-01-01')
  })

  it('refuses what is not a calendar date', () => {
    expect(shiftedDay('2026-02-31', 1)).toBeUndefined()
    expect(shiftedDay('soon', 1)).toBeUndefined()
    expect(shiftedDay(20260301, 1)).toBeUndefined()
    expect(shiftedDay(undefined, 1)).toBeUndefined()
  })
})

describe('requireOmopPseudonymSecret', () => {
  const saved = process.env.OMOP_PSEUDONYM_SECRET
  afterEach(() => {
    if (saved === undefined) delete process.env.OMOP_PSEUDONYM_SECRET
    else process.env.OMOP_PSEUDONYM_SECRET = saved
  })

  it('refuses a missing or short secret instead of falling back to a default', () => {
    delete process.env.OMOP_PSEUDONYM_SECRET
    expect(() => requireOmopPseudonymSecret()).toThrow(OmopPseudonymKeyError)
    process.env.OMOP_PSEUDONYM_SECRET = 'short'
    expect(() => requireOmopPseudonymSecret()).toThrow(/shorter than 32/)
    process.env.OMOP_PSEUDONYM_SECRET = SECRET
    expect(requireOmopPseudonymSecret()).toBe(SECRET)
  })
})
