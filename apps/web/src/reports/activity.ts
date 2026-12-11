/**
 * Facility activity aggregates from hydrated encounter/appointment/unavailability slices (pure).
 *
 * Wait mean is `encounter.createdAt − appointment.checkedInAt` only when both stamps exist;
 * `waitEligible` vs `waitSampleSize` lets the UI say "on N of M visits".
 */
interface ActivityEncounterSlice {
  id: string
  status: 'in-progress' | 'finished' | 'cancelled'
  /** Local calendar day or datetime — only the YYYY-MM-DD prefix is used. */
  periodStart: string
  /** SyncMeta wall clock (UTC ISO) — proxy for when the visit row was opened. */
  createdAt: string
  practitionerId?: string
  /** Encounter type text / local code — fallback when no appointment type. */
  typeKey: string
}

interface ActivityAppointmentSlice {
  id: string
  status: 'booked' | 'checked-in' | 'completed' | 'cancelled' | 'no-show'
  scheduledStart: string
  checkedInAt?: string
  practitionerId?: string
  appointmentType?: string
  encounterId?: string
  /** How booked; missing → desk. */
  origin?: 'desk' | 'online' | 'account'
}

interface ActivityUnavailabilitySlice {
  practitionerId: string
  start: string
  end: string
  reason?: string
}

export interface ActivityReportInput {
  siteName: string
  periodStart: string
  periodEnd: string
  encounters: readonly ActivityEncounterSlice[]
  appointments: readonly ActivityAppointmentSlice[]
  unavailabilities: readonly ActivityUnavailabilitySlice[]
}

interface ActivityCountRow {
  key: string
  count: number
}

export interface ActivityReport {
  siteName: string
  periodStart: string
  periodEnd: string
  /** Non-cancelled encounters whose periodStart day falls in the period. */
  visitTotal: number
  byDay: ActivityCountRow[]
  byClinician: ActivityCountRow[]
  byType: ActivityCountRow[]
  /** Mean wait in whole minutes when sampleSize > 0; otherwise null. */
  averageWaitMinutes: number | null
  waitSampleSize: number
  /** Completed appointments in period with a check-in path (wait-sample denominator). */
  waitEligible: number
  noShowCount: number
  /** Due visits with known outcome (came or no-show) — no-show rate denominator. */
  attendanceDue: number
  /** No-shows among `attendanceDue`, whole percent; null when none due. */
  noShowPercent: number | null
  byOrigin: ActivityCountRow[]
  staffAbsencesByReason: ActivityCountRow[]
  staffAbsenceWindows: number
}

function dayOf(iso: string): string {
  return iso.slice(0, 10)
}

function inPeriod(iso: string, start: string, end: string): boolean {
  const d = dayOf(iso)
  return d >= start && d <= end
}

function addCount(map: Map<string, number>, key: string, delta = 1): void {
  map.set(key, (map.get(key) ?? 0) + delta)
}

function toSortedRows(map: Map<string, number>): ActivityCountRow[] {
  return [...map.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => {
      if (a.count !== b.count) return b.count - a.count
      return a.key.localeCompare(b.key)
    })
}

/** Inclusive calendar overlap of [windowStart, windowEnd) with [periodStart, periodEnd] days. */
function windowOverlapsPeriod(
  windowStart: string,
  windowEnd: string,
  periodStart: string,
  periodEnd: string,
): boolean {
  const ws = dayOf(windowStart)
  // End is exclusive on the entity; a same-day morning leave still overlaps that day.
  const we = dayOf(windowEnd)
  return ws <= periodEnd && we >= periodStart
}

function waitMinutes(checkedInAt: string, encounterCreatedAt: string): number | null {
  const a = Date.parse(checkedInAt)
  const b = Date.parse(encounterCreatedAt)
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null
  return Math.round((b - a) / 60_000)
}

export function buildActivityReport(input: ActivityReportInput): ActivityReport {
  const byDay = new Map<string, number>()
  const byClinician = new Map<string, number>()
  const byType = new Map<string, number>()

  const appointmentByEncounter = new Map<string, ActivityAppointmentSlice>()
  for (const a of input.appointments) {
    if (!a.encounterId) continue
    const prev = appointmentByEncounter.get(a.encounterId)
    // Prefer the typed appointment when two share an encounter id.
    if (!prev || (!prev.appointmentType && a.appointmentType)) {
      appointmentByEncounter.set(a.encounterId, a)
    }
  }

  const visits = input.encounters.filter(
    (e) => e.status !== 'cancelled' && inPeriod(e.periodStart, input.periodStart, input.periodEnd),
  )

  for (const e of visits) {
    addCount(byDay, dayOf(e.periodStart))
    const appt = appointmentByEncounter.get(e.id)
    const clinician = e.practitionerId ?? appt?.practitionerId ?? 'unassigned'
    addCount(byClinician, clinician)
    const typeKey = appt?.appointmentType || e.typeKey || 'untyped'
    addCount(byType, typeKey)
  }

  let waitSum = 0
  let waitSampleSize = 0
  let waitEligible = 0
  for (const a of input.appointments) {
    if (a.status !== 'completed') continue
    if (!inPeriod(a.scheduledStart, input.periodStart, input.periodEnd)) continue
    if (!a.checkedInAt || !a.encounterId) continue
    waitEligible += 1
    const enc = input.encounters.find((e) => e.id === a.encounterId)
    if (!enc) continue
    const mins = waitMinutes(a.checkedInAt, enc.createdAt)
    if (mins == null) continue
    waitSum += mins
    waitSampleSize += 1
  }

  let noShowCount = 0
  let attendanceDue = 0
  const byOrigin = new Map<string, number>()
  for (const a of input.appointments) {
    if (!inPeriod(a.scheduledStart, input.periodStart, input.periodEnd)) continue
    if (a.status !== 'cancelled') addCount(byOrigin, a.origin ?? 'desk')
    if (a.status === 'no-show') noShowCount += 1
    if (a.status === 'no-show' || a.status === 'checked-in' || a.status === 'completed') {
      attendanceDue += 1
    }
  }

  const staffByReason = new Map<string, number>()
  let staffAbsenceWindows = 0
  for (const u of input.unavailabilities) {
    if (!windowOverlapsPeriod(u.start, u.end, input.periodStart, input.periodEnd)) continue
    staffAbsenceWindows += 1
    addCount(staffByReason, u.reason ?? 'other')
  }

  return {
    siteName: input.siteName,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    visitTotal: visits.length,
    byDay: [...byDay.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    byClinician: toSortedRows(byClinician),
    byType: toSortedRows(byType),
    averageWaitMinutes: waitSampleSize > 0 ? Math.round(waitSum / waitSampleSize) : null,
    waitSampleSize,
    waitEligible,
    noShowCount,
    attendanceDue,
    noShowPercent: attendanceDue > 0 ? Math.round((100 * noShowCount) / attendanceDue) : null,
    byOrigin: toSortedRows(byOrigin),
    staffAbsencesByReason: toSortedRows(staffByReason),
    staffAbsenceWindows,
  }
}
