import { afterEach, describe, expect, it } from 'vitest'
import { setActiveLocale } from '@/i18n/locale'
import {
  weekStart,
  formatDayMedium,
  formatDayNumber,
  formatRecordedDate,
  formatRecordedDateTime,
  formatRecordedDay,
  formatMonthShort,
  formatMonthSpan,
  formatMonthYear,
  formatTime,
  formatWeekRange,
  isSameDay,
  snapSelectedDay,
} from './agendaFormat'

describe('agendaFormat', () => {
  it('starts a week on its Monday', () => {
    expect(weekStart('2026-07-15')).toBe('2026-07-13')
    expect(weekStart('2026-07-19')).toBe('2026-07-13')
    expect(weekStart('2026-07-13')).toBe('2026-07-13')
  })

  afterEach(() => {
    setActiveLocale('fr')
  })

  it('formats week range in French', () => {
    setActiveLocale('fr')
    expect(formatWeekRange('2026-07-13', '2026-07-19')).toMatch(/13.*19.*2026/)
    expect(formatMonthYear('2026-07-14')).toMatch(/juillet/i)
  })

  it('formats week range in English when locale is en', () => {
    setActiveLocale('en')
    expect(formatMonthYear('2026-07-14')).toMatch(/July/i)
    expect(formatWeekRange('2026-07-13', '2026-07-19')).toMatch(/Jul/i)
  })

  it('names one month when a span stays inside it, and both when it crosses', () => {
    setActiveLocale('fr')
    expect(formatMonthSpan('2026-10-05', '2026-10-19')).toBe(formatMonthYear('2026-10-05'))
    const crossing = formatMonthSpan('2026-10-20', '2026-11-03')
    expect(crossing).toMatch(/octobre/i)
    expect(crossing).toMatch(/novembre/i)
    // Across a new year each month keeps its own year, so January is not read as last January.
    const newYear = formatMonthSpan('2026-12-28', '2027-01-11')
    expect(newYear).toMatch(/2026/)
    expect(newYear).toMatch(/2027/)
    expect(formatMonthShort('2026-11-01')).toMatch(/nov/i)
  })

  it('formats time and day number', () => {
    expect(formatDayNumber('2026-07-14')).toBe('14')
    expect(formatTime('2026-07-14T09:30:00')).toMatch(/09:30/)
  })

  it('formats a short day without the raw ISO date', () => {
    setActiveLocale('fr')
    const label = formatDayMedium('2026-10-03')
    expect(label).toMatch(/3/)
    expect(label).toMatch(/oct/i)
    expect(label).not.toContain('2026-10-03')
  })

  it('formats a wall-clock day as written, and an instant as the local calendar day', () => {
    setActiveLocale('fr')
    expect(formatRecordedDay('2026-10-03T23:30:00')).toBe(formatDayMedium('2026-10-03'))
    const instant = new Date(2026, 9, 3, 0, 30, 0).toISOString()
    expect(formatRecordedDay(instant)).toBe(formatDayMedium('2026-10-03'))
    expect(formatRecordedDay('')).toBe('')
  })

  it('formats a dated stamp with its year, on the workstation day, never the UTC one', () => {
    setActiveLocale('fr')
    const label = formatRecordedDate('2026-10-03')
    expect(label).toMatch(/3/)
    expect(label).toMatch(/oct/i)
    expect(label).toMatch(/2026/)
    expect(label).not.toContain('2026-10-03')
    // 00:30 local on the 3rd is the 2nd in UTC west of Greenwich, the 3rd here — and in the UI.
    const instant = new Date(2026, 9, 3, 0, 30, 0).toISOString()
    expect(formatRecordedDate(instant)).toBe(label)
    expect(formatRecordedDate('')).toBe('')
    expect(formatRecordedDate('not a date')).toBe('not a date')
  })

  it('formats a deadline with its time, in the active locale', () => {
    setActiveLocale('fr')
    const at = new Date(2026, 9, 3, 9, 30, 0).toISOString()
    const fr = formatRecordedDateTime(at)
    expect(fr).toMatch(/2026/)
    expect(fr).toMatch(/09:30/)
    setActiveLocale('en')
    expect(formatRecordedDateTime(at)).toMatch(/Oct/)
    expect(formatRecordedDateTime('garbage')).toBe('garbage')
  })

  it('snaps selected day to today when in week', () => {
    const days = ['2026-07-13', '2026-07-14', '2026-07-15']
    expect(snapSelectedDay(days, '2026-07-20', '2026-07-14')).toBe('2026-07-14')
  })

  it('detects same calendar day', () => {
    expect(isSameDay('2026-07-14T08:00:00', '2026-07-14T18:00:00')).toBe(true)
  })
})
