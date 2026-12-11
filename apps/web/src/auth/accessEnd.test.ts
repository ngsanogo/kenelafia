import { afterEach, describe, expect, it, vi } from 'vitest'
import { facilityToday, userAccessEnd } from './accessEnd'

describe('facilityToday', () => {
  afterEach(() => vi.useRealTimers())

  it("reads the facility's zone when it is set, whatever the workstation's", () => {
    // 2026-12-31T23:30Z: already the 1st in Nairobi.
    const lateOnNewYearsEve = Date.UTC(2026, 11, 31, 23, 30)
    expect(facilityToday({ timeZone: 'Africa/Nairobi' }, lateOnNewYearsEve)).toBe('2027-01-01')
    expect(facilityToday({ timeZone: 'Africa/Dakar' }, lateOnNewYearsEve)).toBe('2026-12-31')
  })

  it("falls back to the workstation's own day before the facility sets a zone", () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 10, 0))
    expect(facilityToday({})).toBe('2026-06-15')
    expect(facilityToday(null)).toBe('2026-06-15')
  })
})

describe('userAccessEnd', () => {
  it('tells an open, an ending and an ended account apart', () => {
    expect(userAccessEnd({}, '2026-12-01')).toBe('open')
    expect(userAccessEnd({ accessEndsOn: '2026-12-05' }, '2026-12-01')).toBe('ending')
    expect(userAccessEnd({ accessEndsOn: '2026-11-30' }, '2026-12-01')).toBe('ended')
  })
})
