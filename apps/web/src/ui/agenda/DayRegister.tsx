import { useRef, type KeyboardEvent } from 'react'
import { CalendarOff, Globe } from 'lucide-react'
import type { StaffBooking } from '@kenelafia/api-contract'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import { getProgram } from '@/clinical/catalog'
import { S } from '@/i18n'
import { bookingPatientName } from '@/booking/pendingBookings'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { Button, nextTabIndex, TD_CLASS, TH_CLASS } from '@/ui/common/primitives'
import { formatTime } from './agendaFormat'
import { AppointmentStatusMark } from './AppointmentStatusMark'

/** A declared unavailability inside the day, written as a row of the register. */
export interface RegisterUnavailability {
  id: string
  practitionerId: string
  start: string
  end: string
}

type Row =
  | { kind: 'group'; key: string; label: string }
  | { kind: 'now'; key: string; time: string }
  | { kind: 'appointment'; key: string; appointment: Appointment }
  | { kind: 'unavailable'; key: string; window: RegisterUnavailability }
  | { kind: 'pending'; key: string; booking: StaffBooking }

/**
 * The declared unavailabilities that touch `day`, cut to that day: a leave from Monday 14:00 to
 * Wednesday reads "from 14:00" on Monday and the whole day on Tuesday.
 */
export function unavailabilityOnDay(
  windows: readonly RegisterUnavailability[],
  day: string,
): RegisterUnavailability[] {
  return windows
    .filter((w) => w.start.slice(0, 10) <= day && w.end.slice(0, 10) >= day)
    .map((w) => ({
      ...w,
      start: w.start.slice(0, 10) < day ? `${day}T00:00` : w.start,
      end: w.end.slice(0, 10) > day ? `${day}T23:59` : w.end,
    }))
}

/**
 * The order of a register: by time, then — for appointments at the same time — by clinician, then
 * by patient, then by id, so the same day always reads in the same order (the store's own order
 * varies between reads).
 */
export function registerOrder(
  patients: ReadonlyMap<string, Patient>,
  practitionerNames: ReadonlyMap<string, string>,
): (x: Appointment, y: Appointment) => number {
  const who = (a: Appointment) =>
    a.practitionerId ? (practitionerNames.get(a.practitionerId) ?? '') : ''
  const name = (a: Appointment) => {
    const p = patients.get(a.patientId)
    return p ? formatPatientName(p) : ''
  }
  return (x, y) =>
    x.scheduledStart.localeCompare(y.scheduledStart) ||
    who(x).localeCompare(who(y)) ||
    name(x).localeCompare(name(y)) ||
    x.id.localeCompare(y.id)
}

/** Wall-clock "HH:mm" of a local stamp, comparable as text. */
const clock = (stamp: string) => stamp.slice(11, 16)

/**
 * The order of the register: appointments, online bookings still to attach and unavailabilities by
 * time, a morning or afternoon heading where the half-day changes, and the "now" rule before the
 * first thing still to come. Pure, so the order is tested without a DOM.
 */
export function registerRows(
  appointments: readonly Appointment[],
  unavailability: readonly RegisterUnavailability[],
  now: string | null,
  pending: readonly StaffBooking[] = [],
): Row[] {
  const items = [
    ...appointments.map((a) => ({
      at: a.scheduledStart,
      row: { kind: 'appointment', key: a.id, appointment: a } as Row,
    })),
    ...pending.map((b) => ({
      at: b.start,
      row: { kind: 'pending', key: `b-${b.id}`, booking: b } as Row,
    })),
    ...unavailability.map((w) => ({
      at: w.start,
      row: { kind: 'unavailable', key: `u-${w.id}`, window: w } as Row,
    })),
  ].sort((x, y) => x.at.localeCompare(y.at))

  const rows: Row[] = []
  let half = ''
  let nowPlaced = now === null
  for (const { at, row } of items) {
    const thisHalf = clock(at) < '13:00' ? 'morning' : 'afternoon'
    if (!nowPlaced && now !== null && clock(at) > now) {
      if (thisHalf !== half) {
        half = thisHalf
        rows.push(groupRow(thisHalf))
      }
      rows.push({ kind: 'now', key: 'now', time: now })
      nowPlaced = true
    }
    if (thisHalf !== half) {
      half = thisHalf
      rows.push(groupRow(thisHalf))
    }
    rows.push(row)
  }
  if (!nowPlaced && now !== null && items.length > 0) rows.push({ kind: 'now', key: 'now', time: now })
  return rows
}

function groupRow(half: 'morning' | 'afternoon'): Row {
  return {
    kind: 'group',
    key: `g-${half}`,
    label: half === 'morning' ? S.agenda.morning : S.agenda.afternoon,
  }
}

const PAST: ReadonlySet<Appointment['status']> = new Set(['completed', 'no-show', 'cancelled'])

/**
 * The day as a register: one line per patient, a margin of times, aligned columns, rows that grow
 * with a long name instead of clipping it.
 *
 * Keyboard: each patient name is a button in one roving tab stop; the arrow keys move the
 * selection, Home/End jump to the ends, Enter acts (start the visit, or check in — the agenda
 * decides). A click selects; the detail beside the register (or a sheet on a phone) shows it.
 */
export function DayRegister({
  appointments,
  pending = [],
  unavailability,
  patients,
  practitionerNames,
  motiveNames,
  showPractitioner,
  selectedId,
  now,
  onSelect,
  onActivate,
  onAttach,
}: {
  appointments: readonly Appointment[]
  /**
   * Online bookings of the day still waiting for a chart: they hold their time, so the
   * day shows them, each with its way to a chart.
   */
  pending?: readonly StaffBooking[]
  unavailability: readonly RegisterUnavailability[]
  patients: ReadonlyMap<string, Patient>
  practitionerNames: ReadonlyMap<string, string>
  /** The facility's motives by id, archived ones included: what an online booking was made for. */
  motiveNames?: ReadonlyMap<string, string>
  showPractitioner: boolean
  selectedId: string | null
  /** "HH:mm" when the day shown is today, else null (no "now" rule). */
  now: string | null
  onSelect: (appointment: Appointment) => void
  onActivate: (appointment: Appointment) => void
  /** Absent for someone who may not attach a booking. */
  onAttach?: (booking: StaffBooking) => void
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const rows = registerRows(appointments, unavailability, now, pending)
  const ordered = rows.flatMap((r) => (r.kind === 'appointment' ? [r.appointment] : []))
  const tabStop = selectedId ?? ordered[0]?.id ?? null
  const columns = showPractitioner ? 5 : 4

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'Enter') {
      event.preventDefault()
      const a = ordered[index]
      if (a) onActivate(a)
      return
    }
    // Up and down move along the register; left and right are left to the page.
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') return
    const target = nextTabIndex(event.key, index, ordered.length)
    if (target === null) return
    event.preventDefault()
    const next = ordered[target]
    if (!next) return
    onSelect(next)
    buttons.current.get(next.id)?.focus()
  }

  return (
    <table className="w-full border-collapse text-sm">
      <caption className="sr-only">{S.agenda.register}</caption>
      <thead>
        <tr>
          <th scope="col" className={`${TH_CLASS} w-16`}>
            {S.agenda.colTime}
          </th>
          <th scope="col" className={TH_CLASS}>
            {S.agenda.colPatient}
          </th>
          <th scope="col" className={`${TH_CLASS} hidden md:table-cell`}>
            {S.agenda.colReason}
          </th>
          {showPractitioner ? (
            <th scope="col" className={`${TH_CLASS} hidden lg:table-cell`}>
              {S.agenda.colPractitioner}
            </th>
          ) : null}
          <th scope="col" className={TH_CLASS}>
            {S.agenda.colStatus}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          if (row.kind === 'group') {
            return (
              <tr key={row.key}>
                <th
                  colSpan={columns}
                  scope="rowgroup"
                  className="px-3 pt-6 pb-2 text-left text-sm font-semibold text-ink"
                >
                  {row.label}
                </th>
              </tr>
            )
          }
          if (row.kind === 'now') {
            return (
              <tr key={row.key}>
                <td colSpan={columns} className="px-3 py-1">
                  <span
                    aria-hidden="true"
                    className="flex items-center gap-2 text-xs font-semibold text-ink tabular-nums"
                  >
                    {S.agenda.now} {row.time}
                    <span className="flex-1 border-t-2 border-ink" />
                  </span>
                </td>
              </tr>
            )
          }
          if (row.kind === 'unavailable') {
            const w = row.window
            return (
              <tr key={row.key} className="text-muted">
                <td className={`${TD_CLASS} tabular-nums`}>{clock(w.start)}</td>
                <td colSpan={columns - 1} className={TD_CLASS}>
                  <span className="inline-flex items-center gap-1">
                    <CalendarOff size={16} aria-hidden className="shrink-0" />
                    {S.agenda.unavailableRow(clock(w.start), clock(w.end))}
                    {showPractitioner ? `, ${practitionerNames.get(w.practitionerId) ?? ''}` : ''}
                  </span>
                </td>
              </tr>
            )
          }
          if (row.kind === 'pending') {
            const b = row.booking
            const reason = (b.motiveId && motiveNames?.get(b.motiveId)) || S.booking.defaultReason
            const clinician = practitionerNames.get(b.practitionerId)
            return (
              <tr key={row.key} className="text-ink">
                <td className={`${TD_CLASS} font-semibold tabular-nums`}>{clock(b.start)}</td>
                <td className={TD_CLASS}>
                  <span className="text-base font-semibold break-words">
                    {bookingPatientName(b.identity)}
                  </span>
                  <span className="block text-sm text-muted md:hidden">
                    {reason}
                    {showPractitioner && clinician ? `, ${clinician}` : ''}
                  </span>
                </td>
                <td className={`${TD_CLASS} hidden md:table-cell`}>{reason}</td>
                {showPractitioner ? (
                  <td className={`${TD_CLASS} hidden lg:table-cell`}>{clinician ?? ''}</td>
                ) : null}
                <td className={TD_CLASS}>
                  <span className="flex flex-wrap items-center gap-x-2">
                    <span className="whitespace-nowrap text-warn">
                      <Globe size={16} aria-hidden className="mr-1 inline align-text-bottom" />
                      {S.booking.pendingStatus}
                    </span>
                    {onAttach ? (
                      <Button
                        variant="quiet"
                        className="px-2 text-sm"
                        aria-label={`${S.booking.attachOpen}, ${bookingPatientName(b.identity)}`}
                        onPress={() => onAttach(b)}
                      >
                        {S.booking.attachOpen}
                      </Button>
                    ) : null}
                  </span>
                </td>
              </tr>
            )
          }
          const a = row.appointment
          const index = ordered.indexOf(a)
          const selected = a.id === selectedId
          const past = PAST.has(a.status)
          const patient = patients.get(a.patientId)
          const name = patient ? formatPatientName(patient) : S.agenda.unknownPatient
          const program = getProgram(a.programId)?.frLabel ?? a.programId
          const practitioner = a.practitionerId ? practitionerNames.get(a.practitionerId) : undefined
          return (
            <tr
              key={row.key}
              onClick={() => onSelect(a)}
              className={`cursor-pointer transition-colors ${selected ? 'bg-fill-strong' : 'hover:bg-fill'} ${past ? 'text-muted' : 'text-ink'}`}
            >
              <td className={`${TD_CLASS} font-semibold tabular-nums`}>
                {formatTime(a.scheduledStart)}
              </td>
              <td className={TD_CLASS}>
                <button
                  ref={(el) => {
                    if (el) buttons.current.set(a.id, el)
                    else buttons.current.delete(a.id)
                  }}
                  type="button"
                  tabIndex={a.id === tabStop ? 0 : -1}
                  aria-current={selected ? 'true' : undefined}
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelect(a)
                  }}
                  onKeyDown={(e) => onKeyDown(e, index)}
                  className={`rounded-sm text-left text-base break-words ${past ? 'font-normal' : 'font-semibold'}`}
                >
                  {name}
                </button>
                {/* On a phone the reason and the clinician sit under the name. */}
                <span className="block text-sm text-muted md:hidden">
                  {program}
                  {showPractitioner && practitioner ? `, ${practitioner}` : ''}
                </span>
              </td>
              <td className={`${TD_CLASS} hidden md:table-cell`}>{program}</td>
              {showPractitioner ? (
                <td className={`${TD_CLASS} hidden lg:table-cell`}>{practitioner ?? ''}</td>
              ) : null}
              <td className={TD_CLASS}>
                <AppointmentStatusMark appointment={a} />
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
