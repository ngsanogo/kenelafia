import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addCalendarDays,
  localCalendarDate,
  nowIso,
  nowLocalDateTimeIso,
  nowMillis,
  recordedCalendarDay,
  todayLocalIso,
} from './clock'

/** Local wall-clock stamps for scheduling fields; fake timers pin strings in every TZ. */
describe('nowLocalDateTimeIso (scheduling wall-clock stamp)', () => {
  afterEach(() => vi.useRealTimers())

  it('renders the local wall clock, zero-padded, milliseconds included, no zone suffix', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 5, 8, 7, 6, 45))
    expect(nowLocalDateTimeIso()).toBe('2026-01-05T08:07:06.045')
  })

  it('orders lexicographically across a same-second pair (back-to-back check-ins)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 5, 30, 23, 59, 59, 8))
    const first = nowLocalDateTimeIso()
    vi.setSystemTime(new Date(2026, 5, 30, 23, 59, 59, 12))
    const second = nowLocalDateTimeIso()
    expect(first < second).toBe(true)
  })

  it('shares its calendar day with todayLocalIso — the two must never disagree about "today"', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 7, 1, 0, 0, 30, 0))
    expect(nowLocalDateTimeIso().slice(0, 10)).toBe(todayLocalIso())
    expect(todayLocalIso()).toBe('2026-08-01')
    expect(localCalendarDate(new Date().toISOString())).toBe(todayLocalIso())
  })

  it('reads an instant back as the local calendar day, not the UTC prefix', () => {
    const localMidnight = new Date(2026, 7, 1, 0, 30, 0)
    expect(localCalendarDate(localMidnight.toISOString())).toBe('2026-08-01')
  })

  it('adds calendar days across a month boundary', () => {
    expect(addCalendarDays('2026-01-30', 3)).toBe('2026-02-02')
    expect(addCalendarDays('2026-03-01', -1)).toBe('2026-02-28')
  })
})

describe('the instant clock', () => {
  afterEach(() => vi.useRealTimers())

  it('reads the current instant, as milliseconds and as a UTC ISO string', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 9, 11, 21, 5, 0, 7))

    expect(nowMillis()).toBe(Date.UTC(2026, 9, 11, 21, 5, 0, 7))
    expect(nowIso()).toBe('2026-10-11T21:05:00.007Z')
  })
})

describe('calendar days', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('keeps the date part of a value it cannot read as an instant', () => {
    expect(localCalendarDate('2026-07-15 then something unreadable')).toBe('2026-07-15')
  })

  it('reads a stored stamp as its day: an instant in the local zone, the rest as written', () => {
    // 00:30 local is still the day before in UTC east of Greenwich: the prefix would be wrong.
    const halfPastMidnight = new Date(2026, 7, 1, 0, 30, 0)
    expect(recordedCalendarDay(halfPastMidnight.toISOString())).toBe('2026-08-01')
    expect(recordedCalendarDay('2026-08-01T23:30')).toBe('2026-08-01')
    expect(recordedCalendarDay(' 2026-08-01 ')).toBe('2026-08-01')
  })

  it('hands back what is not a date rather than half of it', () => {
    expect(recordedCalendarDay('autrefois, en 1990')).toBe('autrefois, en 1990')
    expect(recordedCalendarDay('  ')).toBe('')
  })

  it('moves a day given with its time of day', () => {
    expect(addCalendarDays('2026-07-15T23:30:00', 1)).toBe('2026-07-16')
  })

  /** Whole calendar days across DST and far-from-UTC zones. */
  it.each(['Europe/Paris', 'Pacific/Kiritimati', 'America/Los_Angeles'])(
    'in %s, moving n days then back n days returns the same day, and n days are n UTC days apart',
    (zone) => {
      vi.stubEnv('TZ', zone)
      const day = fc
        .integer({ min: 0, max: 3 * 365 })
        .map((n) => new Date(Date.UTC(2025, 0, 1 + n)).toISOString().slice(0, 10))
      fc.assert(
        fc.property(day, fc.integer({ min: -400, max: 400 }), (start, n) => {
          const moved = addCalendarDays(start, n)
          const apart =
            (Date.parse(`${moved}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000
          expect([apart, addCalendarDays(moved, -n)]).toEqual([n, start])
        }),
      )
    },
  )
})
