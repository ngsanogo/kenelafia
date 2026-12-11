import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  isValidRecurrence,
  MAX_RECURRENCE_COUNT,
  occurrenceStart,
  recurringStarts,
  type RecurrenceRule,
} from './appointmentRecurrence'

/** Recurring-appointment date math. Wall-clock `YYYY-MM-DDTHH:mm:ss`, time preserved. */

describe('addDays', () => {
  it('adds whole days, keeping the wall-clock time, across a month boundary', () => {
    expect(addDays('2026-01-30T09:00:00', 3)).toBe('2026-02-02T09:00:00')
  })
  it('is timezone-independent (no DST drift on the naive string)', () => {
    expect(addDays('2026-03-28T02:30:00', 1)).toBe('2026-03-29T02:30:00')
  })
})

describe('addMonths — calendar months, day CLAMPED to the target month end', () => {
  it('keeps the same day when it exists', () => {
    expect(addMonths('2026-01-15T10:30:00', 1)).toBe('2026-02-15T10:30:00')
  })
  it('clamps Jan 31 + 1 month to Feb 28 in a common year', () => {
    expect(addMonths('2026-01-31T08:00:00', 1)).toBe('2026-02-28T08:00:00')
  })
  it('clamps to Feb 29 in a leap year', () => {
    expect(addMonths('2024-01-31T00:00:00', 1)).toBe('2024-02-29T00:00:00')
  })
  it('rolls the year over', () => {
    expect(addMonths('2026-11-15T09:00:00', 2)).toBe('2027-01-15T09:00:00')
  })
})

describe('occurrenceStart / recurringStarts', () => {
  it('a series of one is just the first start', () => {
    const rule: RecurrenceRule = { frequency: 'weekly', interval: 1, count: 1 }
    expect(recurringStarts('2026-05-04T14:00:00', rule)).toEqual(['2026-05-04T14:00:00'])
  })

  it('daily, interval 1, count 3', () => {
    const rule: RecurrenceRule = { frequency: 'daily', interval: 1, count: 3 }
    expect(recurringStarts('2026-03-01T09:00:00', rule)).toEqual([
      '2026-03-01T09:00:00',
      '2026-03-02T09:00:00',
      '2026-03-03T09:00:00',
    ])
  })

  it('weekly, interval 2 (every other week)', () => {
    const rule: RecurrenceRule = { frequency: 'weekly', interval: 2, count: 3 }
    expect(recurringStarts('2026-01-05T08:00:00', rule)).toEqual([
      '2026-01-05T08:00:00',
      '2026-01-19T08:00:00', // +14 days
      '2026-02-02T08:00:00', // +28 days
    ])
  })

  it('monthly clamps EACH occurrence from the original start (Mar recovers day 31)', () => {
    // Clamping from the original start, not cumulatively, so Feb clamps to 28 but Mar is 31 again.
    const rule: RecurrenceRule = { frequency: 'monthly', interval: 1, count: 4 }
    expect(recurringStarts('2026-01-31T08:00:00', rule)).toEqual([
      '2026-01-31T08:00:00',
      '2026-02-28T08:00:00',
      '2026-03-31T08:00:00',
      '2026-04-30T08:00:00',
    ])
  })

  it('normalizes a legacy UTC-marked start before generating', () => {
    const rule: RecurrenceRule = { frequency: 'daily', interval: 1, count: 2 }
    expect(recurringStarts('2026-03-01T09:00:00.000Z', rule)).toEqual([
      '2026-03-01T09:00:00',
      '2026-03-02T09:00:00',
    ])
  })

  it('occurrenceStart index 0 is always the first start', () => {
    const rule: RecurrenceRule = { frequency: 'monthly', interval: 3, count: 2 }
    expect(occurrenceStart('2026-06-10T11:00:00', rule, 0)).toBe('2026-06-10T11:00:00')
    expect(occurrenceStart('2026-06-10T11:00:00', rule, 1)).toBe('2026-09-10T11:00:00')
  })
})

describe('isValidRecurrence', () => {
  it('accepts a well-formed rule within bounds', () => {
    expect(isValidRecurrence({ frequency: 'weekly', interval: 1, count: 6 })).toBe(true)
    expect(isValidRecurrence({ frequency: 'daily', interval: 1, count: 1 })).toBe(true)
    expect(isValidRecurrence({ frequency: 'monthly', interval: 2, count: MAX_RECURRENCE_COUNT })).toBe(
      true,
    )
  })
  it('rejects a bad interval, count, or overrun', () => {
    expect(isValidRecurrence({ frequency: 'weekly', interval: 0, count: 6 })).toBe(false)
    expect(isValidRecurrence({ frequency: 'weekly', interval: 1, count: 0 })).toBe(false)
    expect(
      isValidRecurrence({ frequency: 'weekly', interval: 1, count: MAX_RECURRENCE_COUNT + 1 }),
    ).toBe(false)
    expect(isValidRecurrence({ frequency: 'weekly', interval: 1.5, count: 6 })).toBe(false)
    expect(isValidRecurrence({ frequency: 'yearly' as any, interval: 1, count: 6 })).toBe(false)
  })
})
