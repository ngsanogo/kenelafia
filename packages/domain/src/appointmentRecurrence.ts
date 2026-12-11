import { addMinutes, normalizeLocalDateTime } from '@kenelafia/api-contract'

/**
 * Recurring-appointment rules and occurrence-date generation — PURE wall-clock math, no
 * DB, no I/O. A series is MATERIALIZED: each occurrence is a real `Appointment` sharing a `seriesId`
 * (so conflict detection, sync and per-occurrence edits work unchanged); this module only computes the
 * scheduledStart of each occurrence.
 *
 * Datetime convention is `appointmentSlot`'s: LOCAL wall-clock `YYYY-MM-DDTHH:mm:ss`, no zone.
 */

export type RecurrenceFrequency = 'daily' | 'weekly' | 'monthly'

export interface RecurrenceRule {
  frequency: RecurrenceFrequency
  /** Every N periods (>= 1): weekly interval 2 = every other week. */
  interval: number
  /** Total number of occurrences INCLUDING the first (1..{@link MAX_RECURRENCE_COUNT}). */
  count: number
}

/** Hard cap on a generated series — a data-entry slip must not mint thousands of rows. */
export const MAX_RECURRENCE_COUNT = 60

/** True if the rule is well-formed and within bounds (a series of 1 is degenerate but valid). */
export function isValidRecurrence(rule: RecurrenceRule): boolean {
  return (
    (rule.frequency === 'daily' || rule.frequency === 'weekly' || rule.frequency === 'monthly') &&
    Number.isInteger(rule.interval) &&
    rule.interval >= 1 &&
    Number.isInteger(rule.count) &&
    rule.count >= 1 &&
    rule.count <= MAX_RECURRENCE_COUNT
  )
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

/** Adds whole DAYS to a wall-clock datetime (UTC round-trip, TZ-independent — like `addMinutes`). */
export function addDays(value: string, days: number): string {
  return addMinutes(value, days * 24 * 60)
}

/**
 * Adds whole calendar MONTHS to a wall-clock datetime, keeping the time and CLAMPING the day to the
 * target month's last day: Jan 31 + 1 month → Feb 28 (or 29 in a leap year), never a rolled-over
 * Mar 3. Pure string math on the naive wall-clock (no `Date` timezone applied to the result).
 */
export function addMonths(value: string, months: number): string {
  const v = normalizeLocalDateTime(value)
  const y = Number(v.slice(0, 4))
  const m = Number(v.slice(5, 7)) // 1-based
  const d = Number(v.slice(8, 10))
  const time = v.slice(11) // HH:mm:ss
  const total = m - 1 + months
  const targetYear = y + Math.floor(total / 12)
  const targetMonth = ((total % 12) + 12) % 12 // 0-based
  // Day 0 of the NEXT month is the last day of the target month.
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  const day = Math.min(d, lastDay)
  return `${pad(targetYear, 4)}-${pad(targetMonth + 1)}-${pad(day)}T${time}`
}

/** The scheduledStart of occurrence `index` (0 = the first) under `rule`, from `firstStart`. */
export function occurrenceStart(firstStart: string, rule: RecurrenceRule, index: number): string {
  const step = rule.interval * index
  switch (rule.frequency) {
    case 'daily':
      return addDays(firstStart, step)
    case 'weekly':
      return addDays(firstStart, step * 7)
    case 'monthly':
      return addMonths(firstStart, step)
  }
}

/** All occurrence start datetimes of a series (oldest first); the first is `firstStart` itself. */
export function recurringStarts(firstStart: string, rule: RecurrenceRule): string[] {
  const first = normalizeLocalDateTime(firstStart)
  const out: string[] = []
  for (let i = 0; i < rule.count; i++) out.push(occurrenceStart(first, rule, i))
  return out
}
