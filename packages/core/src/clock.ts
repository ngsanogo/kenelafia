/** Wall clock (display + FHIR meta.lastUpdated). Reliable causal ORDER comes from the HLC, not here. */
export type IsoInstant = string

export function nowIso(): IsoInstant {
  return new Date().toISOString()
}

export function nowMillis(): number {
  return Date.now()
}

/**
 * LOCAL calendar date of today ('YYYY-MM-DD'), per the workstation timezone — never the UTC instant.
 * `nowIso().slice(0,10)` would yield yesterday during the first hour after midnight in UTC+ zones (Niger,
 * Nigeria…). Use for any local calendar “today” (agenda, appointments of the day).
 */
export function todayLocalIso(): string {
  return localCalendarDate(new Date().toISOString())
}

/**
 * Calendar day of an instant in the workstation timezone ('YYYY-MM-DD').
 * `iso.slice(0, 10)` is the UTC day of a `Z` timestamp, which is yesterday during the first hours
 * after local midnight in UTC+ zones. Scheduling fields without a zone are already local wall-clock;
 * pass those through only when they are not instants.
 */
export function localCalendarDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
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

/** Move a 'YYYY-MM-DD' calendar day by `days`, staying on the local calendar (noon, so DST cannot skip). */
export function addCalendarDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate.slice(0, 10)}T12:00:00`)
  d.setDate(d.getDate() + days)
  return localCalendarDate(d.toISOString())
}

/**
 * LOCAL wall-clock datetime of now ('YYYY-MM-DDTHH:mm:ss.SSS', no zone) — the scheduling convention
 * (`Appointment.scheduledStart`, unavailability windows). Use when a stamp must ORDER against those
 * fields: a UTC `nowIso()` compares lexicographically wrong against local wall-clock in every
 * non-UTC zone (`checkedInAt`). Milliseconds included so two stamps taken in the same second
 * (two patients checked in back-to-back) still order by real arrival.
 */
export function nowLocalDateTimeIso(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `.${String(d.getMilliseconds()).padStart(3, '0')}`
  )
}
