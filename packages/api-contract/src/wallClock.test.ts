import { describe, expect, it } from 'vitest'
import { instantToWallClock, isTimeZone, wallClockToInstant } from './wallClock.js'

const at = (iso: string): number => Date.parse(iso)

describe('isTimeZone', () => {
  it('accepts IANA zone names and refuses anything else', () => {
    expect(isTimeZone('Africa/Bamako')).toBe(true)
    expect(isTimeZone('Europe/Paris')).toBe(true)
    expect(isTimeZone('UTC')).toBe(true)
    expect(isTimeZone('Mars/Olympus')).toBe(false)
    expect(isTimeZone('')).toBe(false)
    expect(isTimeZone(1)).toBe(false)
  })
})

describe('instantToWallClock', () => {
  it('reads the wall of a zone without daylight saving', () => {
    expect(instantToWallClock(at('2026-10-12T09:00:00Z'), 'Africa/Abidjan')).toBe('2026-10-12T09:00:00')
    expect(instantToWallClock(at('2026-10-12T09:00:00Z'), 'Africa/Lagos')).toBe('2026-10-12T10:00:00')
  })

  it('crosses midnight into the next day when the zone is ahead', () => {
    expect(instantToWallClock(at('2026-10-12T23:30:00Z'), 'Africa/Lagos')).toBe('2026-10-13T00:30:00')
  })
})

describe('wallClockToInstant', () => {
  it('turns a facility wall clock into the instant it happens', () => {
    expect(wallClockToInstant('2026-10-12T09:00:00', 'Africa/Bamako')).toBe(at('2026-10-12T09:00:00Z'))
    expect(wallClockToInstant('2026-10-12T09:00:00', 'Africa/Douala')).toBe(at('2026-10-12T08:00:00Z'))
  })

  it('reads a time that happens twice, when clocks go back, as the earlier instant', () => {
    expect(wallClockToInstant('2026-10-25T02:30:00', 'Europe/Paris')).toBe(at('2026-10-25T00:30:00Z'))
  })

  it('moves a time that never shows, when clocks go forward, by the length of the gap', () => {
    const instant = wallClockToInstant('2026-03-29T02:30:00', 'Europe/Paris')
    expect(instant).toBe(at('2026-03-29T01:30:00Z'))
    expect(instantToWallClock(instant, 'Europe/Paris')).toBe('2026-03-29T03:30:00')
  })

  it('round-trips every hour of a daylight-saving day that exists', () => {
    for (const hour of ['00', '01', '03', '12', '23']) {
      const wall = `2026-03-29T${hour}:15:00`
      expect(instantToWallClock(wallClockToInstant(wall, 'Europe/Paris'), 'Europe/Paris')).toBe(wall)
    }
  })

  it('refuses a wall clock it cannot read', () => {
    expect(() => wallClockToInstant('tomorrow', 'UTC')).toThrow('Invalid slot datetime')
  })
})
