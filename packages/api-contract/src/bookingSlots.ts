/**
 * Free visit starts from weekly hours, motive duration, grid step and busy intervals.
 * Shared by the public booking page and the desk so the two never disagree.
 * Pure: wall-clock strings in/out; "now" is the caller's, in the facility's zone.
 */

import { addMinutes, slotsOverlap } from './appointmentSlot.js'

/** A time already taken, half-open, wall clock. */
export interface TakenInterval {
  start: string
  end: string
}

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7

export interface WeeklyRange {
  weekday: IsoWeekday
  /** `HH:mm`, inclusive. */
  start: string
  /** `HH:mm`, exclusive; a visit must end by then. */
  end: string
  /** Motives this range takes; absent means every motive the clinician offers. */
  motiveIds?: string[]
}

/** Steps a clinician's grid may use, in minutes. */
export const AGENDA_STEPS = [5, 10, 15, 20, 30, 60] as const
export type AgendaStep = (typeof AGENDA_STEPS)[number]

/** Durations a motive may have, in minutes: 5 to 4 hours, by 5. */
export const MOTIVE_MIN_MINUTES = 5
export const MOTIVE_MAX_MINUTES = 240

export interface SlotQuery {
  /** `YYYY-MM-DD`. */
  date: string
  weekly: readonly WeeklyRange[]
  stepMinutes: number
  motiveId: string
  durationMinutes: number
  busy: readonly TakenInterval[]
  /** The first start that may still be offered (now plus the lead time), wall clock. */
  earliest: string
}

export interface OfferedSlot {
  start: string
  end: string
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

export function isHhMm(value: unknown): value is string {
  return typeof value === 'string' && (HHMM.test(value) || value === '24:00')
}

function minutesOf(hhmm: string): number {
  if (hhmm === '24:00') return 24 * 60
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

function wallAt(date: string, minutes: number): string {
  return addMinutes(`${date}T00:00:00`, minutes)
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

export function isIsoDate(value: string): boolean {
  if (!DATE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  if (!y || !m || !d) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

/** The ISO weekday of a `YYYY-MM-DD` date. */
export function isoWeekdayOf(date: string): IsoWeekday {
  const [y, m, d] = date.split('-').map(Number)
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return (weekday === 0 ? 7 : weekday) as IsoWeekday
}

/**
 * The free starts of one day, in order. A range that does not take the motive offers nothing; a
 * start before `earliest` is gone; a visit that would overlap anything busy is not offered.
 */
export function computeOpenSlots(query: SlotQuery): OfferedSlot[] {
  const { date, durationMinutes, stepMinutes } = query
  // Invalid calendar dates must not normalize into another real day.
  if (!isIsoDate(date)) return []
  if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) return []
  if (!Number.isInteger(stepMinutes) || stepMinutes <= 0) return []
  const weekday = isoWeekdayOf(date)
  const offered = new Map<string, OfferedSlot>()
  for (const range of query.weekly) {
    if (range.weekday !== weekday) continue
    if (range.motiveIds && !range.motiveIds.includes(query.motiveId)) continue
    if (!isHhMm(range.start) || !isHhMm(range.end)) continue
    const open = minutesOf(range.start)
    const close = minutesOf(range.end)
    for (let minute = open; minute + durationMinutes <= close; minute += stepMinutes) {
      const start = wallAt(date, minute)
      const end = wallAt(date, minute + durationMinutes)
      if (start < query.earliest) continue
      if (query.busy.some((b) => slotsOverlap(start, end, b.start, b.end))) continue
      offered.set(start, { start, end })
    }
  }
  return [...offered.values()].sort((a, b) => a.start.localeCompare(b.start))
}

/** Is the weekly set well formed: real weekdays, `start < end` on the clock, known motives only. */
export function isValidWeekly(
  weekly: unknown,
  knownMotiveIds?: ReadonlySet<string>,
): weekly is WeeklyRange[] {
  if (!Array.isArray(weekly) || weekly.length > 7 * 6) return false
  return weekly.every((range: unknown) => {
    if (!range || typeof range !== 'object' || Array.isArray(range)) return false
    const r = range as Record<string, unknown>
    if (Object.keys(r).some((key) => !['weekday', 'start', 'end', 'motiveIds'].includes(key)))
      return false
    if (
      typeof r.weekday !== 'number' ||
      !Number.isInteger(r.weekday) ||
      r.weekday < 1 ||
      r.weekday > 7
    ) {
      return false
    }
    if (!isHhMm(r.start) || !isHhMm(r.end) || minutesOf(r.start) >= minutesOf(r.end)) return false
    if (r.motiveIds === undefined) return true
    return (
      Array.isArray(r.motiveIds) &&
      r.motiveIds.every((id) => typeof id === 'string' && (!knownMotiveIds || knownMotiveIds.has(id)))
    )
  })
}

/** A clinician the public page books, with the agenda their free times come from. */
export interface BookableAgenda {
  clinicianId: string
  weekly: readonly WeeklyRange[]
  stepMinutes: number
}

/** One free time and every clinician free then, in the order the agendas were given. */
export interface MergedSlot extends OfferedSlot {
  clinicianIds: string[]
}

/**
 * The free times of several clinicians for one motive, day by day: a start any of them can take,
 * once, with who can. The public page's "first available" offers a time as soon as one clinician
 * has it; the server books the first one listed.
 */
export function mergeOpenSlots(input: {
  dates: readonly string[]
  agendas: readonly BookableAgenda[]
  motive: { id: string; durationMinutes: number }
  busyOf: (clinicianId: string) => readonly TakenInterval[]
  earliest: string
}): { date: string; slots: MergedSlot[] }[] {
  return input.dates.map((date) => {
    const merged = new Map<string, MergedSlot>()
    for (const agenda of input.agendas) {
      const slots = computeOpenSlots({
        date,
        weekly: agenda.weekly,
        stepMinutes: agenda.stepMinutes,
        motiveId: input.motive.id,
        durationMinutes: input.motive.durationMinutes,
        busy: input.busyOf(agenda.clinicianId),
        earliest: input.earliest,
      })
      for (const slot of slots) {
        const seen = merged.get(slot.start)
        if (seen) seen.clinicianIds.push(agenda.clinicianId)
        else merged.set(slot.start, { ...slot, clinicianIds: [agenda.clinicianId] })
      }
    }
    return { date, slots: [...merged.values()].sort((a, b) => a.start.localeCompare(b.start)) }
  })
}
