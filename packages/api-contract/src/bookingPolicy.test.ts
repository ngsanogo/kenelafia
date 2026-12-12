import { describe, expect, it } from 'vitest'
import { DEFAULT_BOOKING_POLICY, isCallingCode, parseBookingPolicy } from './bookingPolicy.js'

const complete = {
  enabled: true,
  horizonDays: 60,
  minLeadMinutes: 120,
  cancelCutoffHours: 24,
  directoryListed: true,
  accessInfo: '  Behind the market, first floor  ',
  presentation: 'General practice and antenatal care.',
  paymentMethods: ['cash', 'mobile-money', 'insurance'],
  languages: ['fr', 'bm'],
}

describe('parseBookingPolicy', () => {
  it('reads a complete policy and trims its texts', () => {
    expect(parseBookingPolicy(complete)).toEqual({
      ...complete,
      accessInfo: 'Behind the market, first floor',
    })
  })

  it('reads the default policy as itself, with online booking closed and the directory unlisted', () => {
    expect(parseBookingPolicy(DEFAULT_BOOKING_POLICY)).toEqual(DEFAULT_BOOKING_POLICY)
    expect(DEFAULT_BOOKING_POLICY.enabled).toBe(false)
    expect(DEFAULT_BOOKING_POLICY.directoryListed).toBe(false)
  })

  it('drops a text that is only blanks', () => {
    expect(parseBookingPolicy({ ...complete, accessInfo: '   ' })).not.toHaveProperty('accessInfo')
  })

  it('refuses a horizon past six months, a negative lead time and a cutoff past three days', () => {
    expect(parseBookingPolicy({ ...complete, horizonDays: 181 })).toBeNull()
    expect(parseBookingPolicy({ ...complete, horizonDays: 0 })).toBeNull()
    expect(parseBookingPolicy({ ...complete, minLeadMinutes: -1 })).toBeNull()
    expect(parseBookingPolicy({ ...complete, cancelCutoffHours: 73 })).toBeNull()
    expect(parseBookingPolicy({ ...complete, cancelCutoffHours: 1.5 })).toBeNull()
  })

  it('refuses an unknown payment method, a repeated one, and a language that is not a code', () => {
    expect(parseBookingPolicy({ ...complete, paymentMethods: ['cheque'] })).toBeNull()
    expect(parseBookingPolicy({ ...complete, paymentMethods: ['cash', 'cash'] })).toBeNull()
    expect(parseBookingPolicy({ ...complete, languages: ['French'] })).toBeNull()
  })

  it('refuses a missing field, an unknown one, and anything that is not an object', () => {
    const { enabled: _enabled, ...withoutEnabled } = complete
    expect(parseBookingPolicy(withoutEnabled)).toBeNull()
    expect(parseBookingPolicy({ ...complete, prices: [] })).toBeNull()
    expect(parseBookingPolicy([])).toBeNull()
    expect(parseBookingPolicy(null)).toBeNull()
  })

  it('refuses a text longer than a thousand characters', () => {
    expect(parseBookingPolicy({ ...complete, presentation: 'x'.repeat(1001) })).toBeNull()
  })
})

describe('isCallingCode', () => {
  it('accepts a plus and one to four digits, not starting with zero', () => {
    expect(isCallingCode('+223')).toBe(true)
    expect(isCallingCode('+1')).toBe(true)
    expect(isCallingCode('+0223')).toBe(false)
    expect(isCallingCode('223')).toBe(false)
    expect(isCallingCode('+22345')).toBe(false)
  })
})
