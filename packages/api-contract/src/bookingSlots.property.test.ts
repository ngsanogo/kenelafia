/** Property checks for `computeOpenSlots` across generated grids and boundary cases. */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  AGENDA_STEPS,
  computeOpenSlots,
  isoWeekdayOf,
  type IsoWeekday,
  type TakenInterval,
} from './bookingSlots.js'

const DAY_MINUTES = 24 * 60
const MOTIVE = 'motive-1'
const pad = (n: number) => String(n).padStart(2, '0')
const hhmm = (minutes: number) =>
  minutes === DAY_MINUTES ? '24:00' : `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
const wall = (date: string, minutes: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + minutes * 60_000).toISOString().slice(0, 19)
const minutesOf = (date: string, wallClock: string) =>
  (Date.parse(`${wallClock}Z`) - Date.parse(`${date}T00:00:00Z`)) / 60_000

/** Any day of 2026. */
const day = fc
  .integer({ min: 0, max: 364 })
  .map((n) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10))

/** Hours open on the day: a start on the five-minute clock, and an end after it up to midnight. */
const hours = fc.integer({ min: 0, max: DAY_MINUTES / 5 - 1 }).chain((open) =>
  fc.integer({ min: open + 1, max: DAY_MINUTES / 5 }).map((close) => ({
    open: open * 5,
    close: close * 5,
  })),
)

/** Busy intervals of the day, in minutes, each at least one minute long. */
const busyMinutes = fc.array(
  fc
    .tuple(fc.integer({ min: 0, max: DAY_MINUTES - 1 }), fc.integer({ min: 1, max: 240 }))
    .map(([start, length]) => ({ start, end: Math.min(start + length, DAY_MINUTES) })),
  { maxLength: 6 },
)

/** The earliest start, often exactly on a slot boundary, where off-by-one rules break. */
const earliestMinute = fc.oneof(
  fc.integer({ min: 0, max: DAY_MINUTES }),
  fc.integer({ min: 0, max: DAY_MINUTES / 15 }).map((quarter) => quarter * 15),
)

const grid = fc.record({
  date: day,
  hours,
  step: fc.constantFrom(...AGENDA_STEPS),
  duration: fc.integer({ min: 1, max: 48 }).map((n) => n * 5),
  busy: busyMinutes,
  earliest: earliestMinute,
})

type Grid = typeof grid extends fc.Arbitrary<infer G> ? G : never

function offered(g: Grid, weekday: IsoWeekday = isoWeekdayOf(g.date)) {
  const busy: TakenInterval[] = g.busy.map((b) => ({
    start: wall(g.date, b.start),
    end: wall(g.date, b.end),
  }))
  return computeOpenSlots({
    date: g.date,
    weekly: [{ weekday, start: hhmm(g.hours.open), end: hhmm(g.hours.close) }],
    stepMinutes: g.step,
    motiveId: MOTIVE,
    durationMinutes: g.duration,
    busy,
    earliest: wall(g.date, g.earliest),
  })
}

describe('computeOpenSlots — properties of the booking grid', () => {
  it('offers only visits inside the hours, of the motive’s length, on the clinician’s grid', () => {
    fc.assert(
      fc.property(grid, (g) => {
        const misplaced = offered(g).filter((s) => {
          const start = minutesOf(g.date, s.start)
          const end = minutesOf(g.date, s.end)
          return !(
            start >= g.hours.open &&
            end <= g.hours.close &&
            end - start === g.duration &&
            (start - g.hours.open) % g.step === 0
          )
        })
        expect(misplaced).toEqual([])
      }),
    )
  })

  it('never offers a visit that overlaps a busy interval', () => {
    fc.assert(
      fc.property(grid, (g) => {
        const clashing = offered(g).filter((s) => {
          const start = minutesOf(g.date, s.start)
          return g.busy.some((b) => start < b.end && b.start < start + g.duration)
        })
        expect(clashing).toEqual([])
      }),
    )
  })

  it('never offers a visit that starts before the earliest time', () => {
    fc.assert(
      fc.property(grid, (g) => {
        expect(offered(g).filter((s) => minutesOf(g.date, s.start) < g.earliest)).toEqual([])
      }),
    )
  })

  it('offers every free start of the grid from the earliest time, in order, the earliest included', () => {
    fc.assert(
      fc.property(grid, (g) => {
        const expected: string[] = []
        for (let m = g.hours.open; m + g.duration <= g.hours.close; m += g.step) {
          const free = g.busy.every((b) => m + g.duration <= b.start || b.end <= m)
          if (m >= g.earliest && free) expected.push(wall(g.date, m))
        }
        expect(offered(g).map((s) => s.start)).toEqual(expected)
      }),
    )
  })

  it('offers nothing on a day of the week the clinician does not receive', () => {
    fc.assert(
      fc.property(grid, fc.integer({ min: 1, max: 6 }), (g, shift) => {
        const other = (((isoWeekdayOf(g.date) - 1 + shift) % 7) + 1) as IsoWeekday
        expect(offered(g, other)).toEqual([])
      }),
    )
  })

  it('offers nothing in hours reserved to other motives', () => {
    fc.assert(
      fc.property(grid, (g) => {
        const slots = computeOpenSlots({
          date: g.date,
          weekly: [
            {
              weekday: isoWeekdayOf(g.date),
              start: hhmm(g.hours.open),
              end: hhmm(g.hours.close),
              motiveIds: ['another-motive'],
            },
          ],
          stepMinutes: g.step,
          motiveId: MOTIVE,
          durationMinutes: g.duration,
          busy: [],
          earliest: wall(g.date, 0),
        })
        expect(slots).toEqual([])
      }),
    )
  })
})
