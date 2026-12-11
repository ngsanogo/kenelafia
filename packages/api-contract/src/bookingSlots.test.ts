import { describe, expect, it } from 'vitest'
import {
  computeOpenSlots,
  isoWeekdayOf,
  isValidWeekly,
  mergeOpenSlots,
  type SlotQuery,
} from './bookingSlots.js'

// Tuesday 13 October 2026.
const TUESDAY = '2026-10-13'

const base: SlotQuery = {
  date: TUESDAY,
  weekly: [{ weekday: 2, start: '08:00', end: '10:00' }],
  stepMinutes: 30,
  motiveId: 'consultation',
  durationMinutes: 30,
  busy: [],
  earliest: '2026-10-12T00:00:00',
}

const starts = (query: SlotQuery): string[] => computeOpenSlots(query).map((s) => s.start.slice(11, 16))

describe('isoWeekdayOf', () => {
  it('reads Monday as 1 and Sunday as 7', () => {
    expect(isoWeekdayOf('2026-10-12')).toBe(1)
    expect(isoWeekdayOf('2026-10-18')).toBe(7)
  })
})

describe('computeOpenSlots', () => {
  it('offers every step of an opening range a visit fits in, and nothing on another weekday', () => {
    expect(starts(base)).toEqual(['08:00', '08:30', '09:00', '09:30'])
    expect(starts({ ...base, date: '2026-10-14' })).toEqual([])
  })

  it('keeps a longer visit inside the range: a 45-minute motive on a 15-minute grid', () => {
    expect(starts({ ...base, durationMinutes: 45, stepMinutes: 15 })).toEqual([
      '08:00',
      '08:15',
      '08:30',
      '08:45',
      '09:00',
      '09:15',
    ])
  })

  it('ends each slot after the motive’s duration, not the grid step', () => {
    expect(computeOpenSlots({ ...base, durationMinutes: 20 })[0]).toEqual({
      start: `${TUESDAY}T08:00:00`,
      end: `${TUESDAY}T08:20:00`,
    })
  })

  it('drops what overlaps a busy time, and keeps what only touches it', () => {
    const busy = [{ start: `${TUESDAY}T08:30:00`, end: `${TUESDAY}T09:00:00` }]
    expect(starts({ ...base, busy })).toEqual(['08:00', '09:00', '09:30'])
  })

  it('drops what starts before the earliest time still offered', () => {
    expect(starts({ ...base, earliest: `${TUESDAY}T08:45:00` })).toEqual(['09:00', '09:30'])
  })

  it('offers a range reserved to some motives only for those motives', () => {
    const weekly = [
      { weekday: 2 as const, start: '08:00', end: '09:00', motiveIds: ['vaccination'] },
      { weekday: 2 as const, start: '09:00', end: '10:00' },
    ]
    expect(starts({ ...base, weekly })).toEqual(['09:00', '09:30'])
    expect(starts({ ...base, weekly, motiveId: 'vaccination' })).toEqual([
      '08:00',
      '08:30',
      '09:00',
      '09:30',
    ])
  })

  it('offers each start once when two ranges overlap, in order', () => {
    const weekly = [
      { weekday: 2 as const, start: '09:00', end: '10:00' },
      { weekday: 2 as const, start: '08:00', end: '09:30' },
    ]
    expect(starts({ ...base, weekly })).toEqual(['08:00', '08:30', '09:00', '09:30'])
  })

  it('offers a range that closes at midnight up to its last fitting start', () => {
    expect(starts({ ...base, weekly: [{ weekday: 2, start: '23:00', end: '24:00' }] })).toEqual([
      '23:00',
      '23:30',
    ])
  })
})

describe('isValidWeekly', () => {
  it('accepts ranges on real weekdays that open before they close', () => {
    expect(
      isValidWeekly([{ weekday: 6, start: '08:00', end: '12:00', motiveIds: ['m1'] }], new Set(['m1'])),
    ).toBe(true)
  })

  it('refuses a range that closes before it opens, a weekday 0, a stray field and an unknown motive', () => {
    expect(isValidWeekly([{ weekday: 2, start: '12:00', end: '08:00' }])).toBe(false)
    expect(isValidWeekly([{ weekday: 0, start: '08:00', end: '12:00' }])).toBe(false)
    expect(isValidWeekly([{ weekday: 2, start: '08:00', end: '12:00', room: 'A' }])).toBe(false)
    expect(
      isValidWeekly([{ weekday: 2, start: '08:00', end: '12:00', motiveIds: ['x'] }], new Set(['m1'])),
    ).toBe(false)
  })
})

describe('mergeOpenSlots', () => {
  const morning = [{ weekday: 2 as const, start: '08:00', end: '09:00' }]
  const late = [{ weekday: 2 as const, start: '08:30', end: '09:30' }]

  it('offers each start once with every clinician free then, in the agendas’ order', () => {
    const [day] = mergeOpenSlots({
      dates: [TUESDAY],
      agendas: [
        { clinicianId: 'b', weekly: late, stepMinutes: 30 },
        { clinicianId: 'a', weekly: morning, stepMinutes: 30 },
      ],
      motive: { id: 'consultation', durationMinutes: 30 },
      busyOf: (id) => (id === 'b' ? [{ start: `${TUESDAY}T08:30:00`, end: `${TUESDAY}T09:00:00` }] : []),
      earliest: '2026-10-12T00:00:00',
    })
    expect(day.slots.map((s) => [s.start.slice(11, 16), s.clinicianIds])).toEqual([
      ['08:00', ['a']],
      ['08:30', ['a']],
      ['09:00', ['b']],
    ])
  })
})

describe('computeOpenSlots refuses what it cannot read', () => {
  /** Wednesday 7 October 2026, open 09:00–11:00 on a half-hour grid: four times. */
  const query = {
    date: '2026-10-07',
    weekly: [{ weekday: 3 as const, start: '09:00', end: '11:00' }],
    stepMinutes: 30,
    motiveId: 'motive-1',
    durationMinutes: 30,
    busy: [],
    earliest: '2026-10-07T00:00:00',
  }

  it('offers the day’s times when everything reads', () => {
    expect(computeOpenSlots(query).map((s) => s.start.slice(11, 16))).toEqual([
      '09:00',
      '09:30',
      '10:00',
      '10:30',
    ])
  })

  it.each([
    { reason: 'an opening not on the clock', start: '9:30', end: '11:00' },
    { reason: 'a closing past midnight', start: '09:00', end: '24:30' },
    { reason: 'a closing hour that does not exist', start: '09:00', end: '25:00' },
    { reason: 'a closing equal to the opening', start: '09:00', end: '09:00' },
    { reason: 'a closing before the opening', start: '11:00', end: '09:00' },
  ])('offers no time for $reason', ({ start, end }) => {
    expect(computeOpenSlots({ ...query, weekly: [{ weekday: 3, start, end }] })).toEqual([])
  })

  it.each([0, -30, 12.5])('offers no time for a visit of %s minutes', (durationMinutes) => {
    expect(computeOpenSlots({ ...query, durationMinutes })).toEqual([])
  })

  it.each([0, -15, 7.5])('offers no time on a grid of %s minutes', (stepMinutes) => {
    expect(computeOpenSlots({ ...query, stepMinutes })).toEqual([])
  })

  it.each([
    'x2026-10-07',
    '2026-10-07x',
    '2026-02-30',
    '2026-13-01',
    '2026-00-10',
    '2026-10-00',
    '2026-09-37',
  ])('offers no time on %j, which is not a calendar date', (date) => {
    // Open every weekday so a mis-parsed date cannot accidentally find hours.
    const everyDay = ([1, 2, 3, 4, 5, 6, 7] as const).map((weekday) => ({
      weekday,
      start: '09:00',
      end: '11:00',
    }))
    expect(computeOpenSlots({ ...query, date, weekly: everyDay })).toEqual([])
  })
})
