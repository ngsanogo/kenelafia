import { describe, expect, it } from 'vitest'
import {
  APPOINTMENT_OCCUPYING_STATUSES,
  addMinutes,
  appointmentEnd,
  minutesBetween,
  normalizeLocalDateTime,
  occupiesSlot,
  slotsOverlap,
} from './appointmentSlot.js'

/** Slot rules shared with the booking server (domain finders live in `@kenelafia/domain`). */
describe('appointment slot rules shared with the booking server', () => {
  it('only a booked or checked-in appointment holds its slot', () => {
    expect(APPOINTMENT_OCCUPYING_STATUSES).toEqual(['booked', 'checked-in'])
    expect(occupiesSlot('booked')).toBe(true)
    expect(occupiesSlot('checked-in')).toBe(true)
    for (const free of ['cancelled', 'no-show', 'completed', undefined, null, 42]) {
      expect(occupiesSlot(free), String(free)).toBe(false)
    }
  })

  it('an appointment without an end lasts the default consultation', () => {
    expect(appointmentEnd({ scheduledStart: '2026-10-07T09:00:00' })).toBe('2026-10-07T09:30:00')
    expect(appointmentEnd({ scheduledStart: '2026-10-07T09:00:00', scheduledEnd: null })).toBe(
      '2026-10-07T09:30:00',
    )
    expect(
      appointmentEnd({
        scheduledStart: '2026-10-07T09:00:00',
        scheduledEnd: '2026-10-07T10:00:00.000Z',
      }),
    ).toBe('2026-10-07T10:00:00')
  })

  it('overlap is half-open and normalises legacy spellings', () => {
    expect(
      slotsOverlap(
        '2026-10-07T09:00:00',
        '2026-10-07T09:30:00',
        '2026-10-07T09:30:00',
        '2026-10-07T10:00:00',
      ),
    ).toBe(false)
    expect(
      slotsOverlap(
        '2026-10-07T09:00:00',
        '2026-10-07T09:30:00',
        '2026-10-07T09:00:00.000Z',
        '2026-10-07T09:30:00Z',
      ),
    ).toBe(true)
    expect(() =>
      slotsOverlap('nine', '2026-10-07T09:30:00', '2026-10-07T09:00:00', '2026-10-07T09:30:00'),
    ).toThrow(/Invalid slot datetime/)
  })
})

describe('normalizeLocalDateTime', () => {
  it('keeps an already-canonical wall-clock time', () => {
    expect(normalizeLocalDateTime('2026-07-16T09:00:00')).toBe('2026-07-16T09:00:00')
  })

  it('tolerates legacy rows (milliseconds and/or Z) without shifting the displayed time', () => {
    // Wall digits stay as written: 09:00 must stay 09:00 (no zone shift).
    expect(normalizeLocalDateTime('2026-07-16T09:00:00.000Z')).toBe('2026-07-16T09:00:00')
    expect(normalizeLocalDateTime('2026-07-16T09:00:00Z')).toBe('2026-07-16T09:00:00')
  })

  it('completes a bare date to midnight', () => {
    expect(normalizeLocalDateTime('2026-07-16')).toBe('2026-07-16T00:00:00')
  })

  it('rejects an unreadable value rather than computing a bogus slot', () => {
    expect(() => normalizeLocalDateTime('demain matin')).toThrow(/Invalid slot datetime/)
  })

  it('reads a value surrounded by spaces', () => {
    expect(normalizeLocalDateTime(' 2026-07-16T09:00:00 ')).toBe('2026-07-16T09:00:00')
  })

  it.each([
    'x2026-07-16T09:00:00',
    '2026-07-16T09:00:00x',
    'x2026-07-16',
    '2026-07-16x',
    '2026-7-16T09:00:00',
    '2026-07-16T09:00:00.000Zx',
    'x2026-07-16T09:00:00.000Z',
  ])('rejects %j, which only contains a date-time', (value) => {
    expect(() => normalizeLocalDateTime(value)).toThrow(/Invalid slot datetime/)
  })
})

describe('addMinutes', () => {
  it('adds minutes', () => {
    expect(addMinutes('2026-07-16T09:00:00', 30)).toBe('2026-07-16T09:30:00')
    expect(addMinutes('2026-07-16T09:45:00', 30)).toBe('2026-07-16T10:15:00')
  })

  it('rolls over to the next day', () => {
    expect(addMinutes('2026-07-16T23:45:00', 30)).toBe('2026-07-17T00:15:00')
  })

  it('rejects a wall-clock time that has the right shape but is not a time', () => {
    expect(() => addMinutes('2026-13-45T09:00:00', 30)).toThrow(/Invalid slot datetime/)
  })

  it('accepts negative minutes', () => {
    expect(addMinutes('2026-07-16T09:00:00', -15)).toBe('2026-07-16T08:45:00')
  })

  it('does NOT depend on the machine timezone (the classic scheduling trap)', () => {
    // Parsed as UTC then written naive — not via `new Date('…T09:00:00')` (local zone).
    expect(addMinutes('2026-07-16T09:00:00', 0)).toBe('2026-07-16T09:00:00')
    expect(addMinutes('2026-01-15T09:00:00', 0)).toBe('2026-01-15T09:00:00')
  })
})

describe('minutesBetween', () => {
  it('measures a duration', () => {
    expect(minutesBetween('2026-07-16T09:00:00', '2026-07-16T09:30:00')).toBe(30)
  })
  it('returns a negative value when the end precedes the start', () => {
    expect(minutesBetween('2026-07-16T09:30:00', '2026-07-16T09:00:00')).toBe(-30)
  })
})

describe('slotsOverlap', () => {
  const a1 = '2026-07-16T09:00:00'
  const a2 = '2026-07-16T09:30:00'

  it('detects a partial overlap, from either side', () => {
    expect(slotsOverlap(a1, a2, '2026-07-16T09:15:00', '2026-07-16T09:45:00')).toBe(true)
    expect(slotsOverlap(a1, a2, '2026-07-16T08:45:00', '2026-07-16T09:15:00')).toBe(true)
  })

  it('detects containment (either way round)', () => {
    expect(slotsOverlap(a1, a2, '2026-07-16T09:10:00', '2026-07-16T09:20:00')).toBe(true)
    expect(slotsOverlap(a1, a2, '2026-07-16T08:00:00', '2026-07-16T11:00:00')).toBe(true)
  })

  it('detects identical slots', () => {
    expect(slotsOverlap(a1, a2, a1, a2)).toBe(true)
  })

  it('lets two BACK-TO-BACK slots through (09:00-09:30 then 09:30-10:00)', () => {
    // Half-open intervals: abutting ends must not count as overlap.
    expect(slotsOverlap(a1, a2, '2026-07-16T09:30:00', '2026-07-16T10:00:00')).toBe(false)
    expect(slotsOverlap(a1, a2, '2026-07-16T08:30:00', a1)).toBe(false)
  })

  it('lets disjoint slots or a different day through', () => {
    expect(slotsOverlap(a1, a2, '2026-07-16T14:00:00', '2026-07-16T14:30:00')).toBe(false)
    expect(slotsOverlap(a1, a2, '2026-07-17T09:00:00', '2026-07-17T09:30:00')).toBe(false)
  })

  it('ignores a zero-length slot (it occupies nothing), whichever side it is on', () => {
    expect(slotsOverlap(a1, a2, '2026-07-16T09:15:00', '2026-07-16T09:15:00')).toBe(false)
    expect(slotsOverlap('2026-07-16T09:15:00', '2026-07-16T09:15:00', a1, a2)).toBe(false)
  })

  it('ignores a slot that ends before it starts, whichever side it is on', () => {
    expect(slotsOverlap(a2, a1, '2026-07-16T08:00:00', '2026-07-16T11:00:00')).toBe(false)
    expect(slotsOverlap('2026-07-16T08:00:00', '2026-07-16T11:00:00', a2, a1)).toBe(false)
  })

  it('compares correctly across legacy formats', () => {
    expect(slotsOverlap(a1, a2, '2026-07-16T09:15:00.000Z', '2026-07-16T09:45:00.000Z')).toBe(true)
  })
})
