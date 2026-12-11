import { describe, expect, it } from 'vitest'
import { CLOCK_SKEW_ALERT_MS, isClockSkewAlarming, measureClockSkew } from './clockSkew'

describe('clock skew (OFF-08)', () => {
  it('sets the server time against the midpoint of the round trip', () => {
    const server = Date.parse('2026-10-05T10:00:00.000Z')
    // Sent 400 ms before the server stamped, received 400 ms after: no skew.
    expect(measureClockSkew('2026-10-05T10:00:00.000Z', server - 400, server + 400)).toBe(0)
    // A clock two hours behind.
    const behind = server - 2 * 3_600_000
    expect(measureClockSkew('2026-10-05T10:00:00.000Z', behind - 100, behind + 100)).toBe(-7_200_000)
  })

  it('measures nothing from a missing or unreadable server time', () => {
    expect(measureClockSkew('', 1, 2)).toBeNull()
    expect(measureClockSkew('not a date', 1, 2)).toBeNull()
  })

  it('alarms beyond five minutes either way, and not at the edge', () => {
    expect(isClockSkewAlarming(CLOCK_SKEW_ALERT_MS)).toBe(false)
    expect(isClockSkewAlarming(CLOCK_SKEW_ALERT_MS + 1)).toBe(true)
    expect(isClockSkewAlarming(-(CLOCK_SKEW_ALERT_MS + 1))).toBe(true)
    expect(isClockSkewAlarming(null)).toBe(false)
  })
})
