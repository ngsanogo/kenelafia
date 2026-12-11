/** French date/time formatting for the agenda (SSOT display layer). Uses active UI locale. */

import { localCalendarDate } from '@/core/clock'
import { getIntlLocaleTag } from '@/i18n/locale'

function fmtDate(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(getIntlLocaleTag(), options)
}

function noon(isoDate: string): Date {
  return new Date(`${isoDate}T12:00:00`)
}

/** "juillet 2026" / "July 2026" */
export function formatMonthYear(isoDate: string): string {
  return fmtDate({ month: 'long', year: 'numeric' }).format(noon(isoDate))
}

/** "octobre – novembre 2026" / "December 2026 – January 2027" — one month alone when both agree. */
export function formatMonthSpan(startIso: string, endIso: string): string {
  return fmtDate({ month: 'long', year: 'numeric' }).formatRange(noon(startIso), noon(endIso))
}

/** "nov." / "Nov" */
export function formatMonthShort(isoDate: string): string {
  return fmtDate({ month: 'short' }).format(noon(isoDate))
}

/** "lun." / "Mon" */
export function formatWeekdayShort(isoDate: string): string {
  return fmtDate({ weekday: 'short' }).format(noon(isoDate)).replace(/\.$/, '')
}

/** "14 juil." / "Jul 14" — a date beside a time, without repeating the year. */
export function formatDayMedium(isoDate: string): string {
  return fmtDate({ day: 'numeric', month: 'short' }).format(noon(isoDate))
}

/**
 * Calendar day of a stored stamp, as `YYYY-MM-DD`.
 * A zone suffix (`Z` or `+01:00`) is an instant: the workstation's day.
 * A bare date or a wall-clock without a zone is already that day — do not shift it.
 */
export function recordedCalendarDay(iso: string): string {
  const trimmed = iso.trim()
  if (!trimmed) return ''
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed)
  const day = zoned ? localCalendarDate(trimmed) : trimmed.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : trimmed
}

/** A stored day as the clinician should read it ("14 juil." / "Jul 14"). */
export function formatRecordedDay(iso: string): string {
  const day = recordedCalendarDay(iso)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day
  return formatDayMedium(day)
}

/**
 * A stored day WITH its year, as the clinician should read it ("14 juil. 2026" / "14 Jul 2026"):
 * the form for a record's history, a due date, a register or a printed document, where the year is
 * part of the fact. The day is the workstation's ({@link recordedCalendarDay}), never the UTC day a
 * `.slice(0, 10)` of an instant gives — a visit recorded at 00:30 in UTC+1 is the visit of that day.
 * Anything that is not a date comes back unchanged rather than as "Invalid Date".
 */
export function formatRecordedDate(iso: string): string {
  const day = recordedCalendarDay(iso)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day
  return fmtDate({ day: 'numeric', month: 'short', year: 'numeric' }).format(noon(day))
}

/**
 * A stored instant as a day AND a time of the workstation ("14 juil. 2026, 09:30"): for a deadline
 * that falls at a precise time — a 24-hour grant ends at the minute it was given, and "until the
 * 14th" alone reads as "the whole of the 14th".
 */
export function formatRecordedDateTime(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return iso
  return fmtDate({ dateStyle: 'medium', timeStyle: 'short' }).format(at)
}

/** "14" */
export function formatDayNumber(isoDate: string): string {
  return fmtDate({ day: 'numeric' }).format(noon(isoDate))
}

/** "lundi 14 juillet 2026" */
export function formatDayLong(isoDate: string): string {
  return fmtDate({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(
    noon(isoDate),
  )
}

/** "14 – 20 juil. 2026" */
export function formatWeekRange(startIso: string, endIso: string): string {
  const start = fmtDate({ day: 'numeric', month: 'short' }).format(noon(startIso))
  const end = fmtDate({ day: 'numeric', month: 'short', year: 'numeric' }).format(noon(endIso))
  return `${start} – ${end}`
}

/** "09:00" */
export function formatTime(isoDateTime: string): string {
  return fmtDate({ hour: '2-digit', minute: '2-digit' }).format(new Date(isoDateTime))
}

export function isSameDay(a: string, b: string): boolean {
  return a.slice(0, 10) === b.slice(0, 10)
}

function isToday(isoDate: string, todayIso: string): boolean {
  return isSameDay(isoDate, todayIso)
}

export function snapSelectedDay(days: readonly string[], preferred: string, todayIso: string): string {
  if (days.includes(preferred)) return preferred
  const todayInWeek = days.find((d) => isToday(d, todayIso))
  return todayInWeek ?? days[0] ?? preferred
}

/** The Monday of the week holding `isoDate` ("2026-07-15" → "2026-07-13"). */
export function weekStart(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00`)
  const day = d.getDay()
  const diff = day === 0 ? -6 : 1 - day
  d.setDate(d.getDate() + diff)
  // Noon, then the local calendar day: the UTC instant of local noon stays on the same date.
  return localCalendarDate(d.toISOString())
}
