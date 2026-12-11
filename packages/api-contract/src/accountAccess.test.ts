import { describe, expect, it } from 'vitest'
import { accessEndState, facilityDay, isAccountIdle } from './accountAccess.js'

describe('accessEndState', () => {
  it('stays open with no last day, and up to a week before it', () => {
    expect(accessEndState(null, '2026-12-01')).toBe('open')
    expect(accessEndState(undefined, '2026-12-01')).toBe('open')
    expect(accessEndState('2026-12-09', '2026-12-01')).toBe('open')
  })

  it('is ending within the week, the last day itself included', () => {
    expect(accessEndState('2026-12-08', '2026-12-01')).toBe('ending')
    expect(accessEndState('2026-12-01', '2026-12-01')).toBe('ending')
  })

  it('has ended the day after the last day, across a month and a year', () => {
    expect(accessEndState('2026-11-30', '2026-12-01')).toBe('ended')
    expect(accessEndState('2026-12-31', '2027-01-01')).toBe('ended')
  })

  it('reads a value that is not a calendar day as ended', () => {
    expect(accessEndState('2026-02-30', '2026-01-01')).toBe('ended')
    expect(accessEndState('31/12/2026', '2026-01-01')).toBe('ended')
  })
})

describe('facilityDay', () => {
  // 2026-12-31T23:30Z: still the 31st in Dakar (UTC), already the 1st in Nairobi (UTC+3).
  const lateOnNewYearsEve = Date.UTC(2026, 11, 31, 23, 30)

  it('reads the day on the facility wall clock', () => {
    expect(facilityDay('Africa/Dakar', lateOnNewYearsEve)).toBe('2026-12-31')
    expect(facilityDay('Africa/Nairobi', lateOnNewYearsEve)).toBe('2027-01-01')
  })

  it('falls back to UTC when the facility has no valid zone', () => {
    expect(facilityDay(undefined, lateOnNewYearsEve)).toBe('2026-12-31')
    expect(facilityDay('Mars/Olympus', lateOnNewYearsEve)).toBe('2026-12-31')
  })
})

describe('isAccountIdle', () => {
  const DAY = 86_400_000
  const now = Date.UTC(2026, 10, 30, 12)
  const usedDaysAgo = (days: number, role = 'Physician') => ({ role, lastActiveMs: now - days * DAY })

  it('is idle once the delay has fully run, not on its last instant', () => {
    expect(isAccountIdle(usedDaysAgo(90), 90, now)).toBe(false)
    expect(isAccountIdle({ role: 'Physician', lastActiveMs: now - 90 * DAY - 1 }, 90, now)).toBe(true)
  })

  it('is never idle while the rule is off', () => {
    expect(isAccountIdle(usedDaysAgo(3650), 0, now)).toBe(false)
  })

  it('is never idle when nothing is known of its use', () => {
    expect(isAccountIdle({ role: 'Physician', lastActiveMs: null }, 90, now)).toBe(false)
  })

  it('spares whoever manages the accounts, and no other role', () => {
    expect(isAccountIdle(usedDaysAgo(365, 'ItAdmin'), 90, now)).toBe(false)
    expect(isAccountIdle(usedDaysAgo(365, 'TechnicalSupport'), 90, now)).toBe(true)
    expect(isAccountIdle(usedDaysAgo(365, 'not-a-role'), 90, now)).toBe(true)
  })

  it('a clock running behind the last use does not close the account', () => {
    expect(isAccountIdle(usedDaysAgo(-2), 90, now)).toBe(false)
  })
})
