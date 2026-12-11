/**
 * Appointment SLOT rules shared by the workstation agenda and the server's patient booking:
 * one wall-clock format, one overlap rule, one list of statuses that hold a slot.
 *
 * WHY HERE. The agenda (`@kenelafia/domain/appointmentSlot`, which re-exports these and builds its
 * conflict finders on them) and the booking server (`apps/sync-api/src/booking/service.ts`, which
 * computes the free times a patient is offered) must agree on when a practitioner is busy, or a
 * slot one side sees taken the other could offer. The contract is the one package both import.
 *
 * Pure: no database, no clock read.
 *
 * ── Datetime convention ──────────────────────────────────────────────────────
 * `Appointment.scheduledStart` / `scheduledEnd` are LOCAL WALL-CLOCK datetimes with NO zone:
 * `YYYY-MM-DDTHH:mm:ss`. "09:00" means "09:00 on the wall of that facility" — never an instant. The
 * agenda compares and slices these strings directly (`scheduledStart.slice(0, 10)` for the day,
 * lexicographic range queries); a wall-clock string keeps the 9 o'clock appointment at 9 o'clock on
 * every screen, with zero conversion. Some rows were written as UTC instants
 * (`...T09:00:00.000Z`, demo seed); {@link normalizeLocalDateTime} accepts them.
 */

/** Duration applied when a slot carries no explicit end (legacy rows, follow-up auto-booking). */
export const DEFAULT_APPOINTMENT_MINUTES = 30

/**
 * Appointment statuses that actually occupy the practitioner. A cancelled, missed or finished
 * appointment frees the slot — the agenda would cry wolf otherwise, and the booking page would hide
 * a time that is free.
 */
export const APPOINTMENT_OCCUPYING_STATUSES = ['booked', 'checked-in'] as const

/** Does an appointment in this status hold its slot? Anything else — or no status — does not. */
export function occupiesSlot(status: unknown): boolean {
  return (APPOINTMENT_OCCUPYING_STATUSES as readonly unknown[]).includes(status)
}

const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

/**
 * Canonical wall-clock form `YYYY-MM-DDTHH:mm:ss`.
 * Tolerates milliseconds and a trailing `Z` (legacy rows), and a bare `YYYY-MM-DD` (midnight).
 * Throws on anything else rather than silently computing a wrong slot.
 */
export function normalizeLocalDateTime(value: string): string {
  const v = value.trim()
  if (LOCAL_DATETIME.test(v)) return v
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return `${v}T00:00:00`
  // Legacy: strip milliseconds and/or the zone marker, keeping the wall-clock reading as-is.
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z?$/.exec(v)
  if (m?.[1]) return m[1]
  throw new Error(`Invalid slot datetime: ${v}`)
}

/**
 * Wall-clock + minutes, with day rollover. Implemented via UTC arithmetic on purpose: reading the
 * naive string AS UTC and writing the result back naive is an exact round-trip, independent of the
 * machine's timezone — `new Date('2026-07-16T09:00:00')` would NOT be (it applies the local zone).
 */
export function addMinutes(value: string, minutes: number): string {
  const ms = Date.parse(`${normalizeLocalDateTime(value)}Z`)
  if (Number.isNaN(ms)) throw new Error(`Invalid slot datetime: ${value}`)
  return new Date(ms + minutes * 60_000).toISOString().slice(0, 19)
}

/** Whole minutes between two wall-clock datetimes (negative if `end` precedes `start`). */
export function minutesBetween(start: string, end: string): number {
  const a = Date.parse(`${normalizeLocalDateTime(start)}Z`)
  const b = Date.parse(`${normalizeLocalDateTime(end)}Z`)
  return Math.round((b - a) / 60_000)
}

/** End of a slot: its explicit end, or start + {@link DEFAULT_APPOINTMENT_MINUTES}. */
export function appointmentEnd(slot: { scheduledStart: string; scheduledEnd?: string | null }): string {
  if (slot.scheduledEnd) return normalizeLocalDateTime(slot.scheduledEnd)
  return addMinutes(slot.scheduledStart, DEFAULT_APPOINTMENT_MINUTES)
}

/**
 * Half-open interval overlap: [aStart, aEnd) ∩ [bStart, bEnd) ≠ ∅, on normalised wall-clock
 * strings. Half-open is what makes back-to-back slots legal — 09:00–09:30 and 09:30–10:00 do NOT
 * overlap. A zero-length slot (start === end) occupies nothing and never conflicts.
 */
export function slotsOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  const a1 = normalizeLocalDateTime(aStart)
  const a2 = normalizeLocalDateTime(aEnd)
  const b1 = normalizeLocalDateTime(bStart)
  const b2 = normalizeLocalDateTime(bEnd)
  if (a1 >= a2 || b1 >= b2) return false
  // Lexicographic comparison IS chronological for this fixed-width format.
  return a1 < b2 && b1 < a2
}
