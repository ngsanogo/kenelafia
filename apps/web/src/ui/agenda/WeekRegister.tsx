import { CalendarOff, Globe, Plus } from 'lucide-react'
import type { StaffBooking } from '@kenelafia/api-contract'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import { S } from '@/i18n'
import { bookingPatientName, pendingOnDay } from '@/booking/pendingBookings'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { IconButton } from '@/ui/common/primitives'
import { formatDayLong, formatDayNumber, formatTime, formatWeekdayShort } from './agendaFormat'
import { AppointmentStatusMark } from './AppointmentStatusMark'
import { registerOrder, unavailabilityOnDay, type RegisterUnavailability } from './DayRegister'

/**
 * The week as seven short registers side by side: each day lists its appointments in time order,
 * and a long name wraps instead of being clipped by a time grid. A day's heading opens
 * that day's register; its "+" books on that day; an appointment opens its detail.
 */
export function WeekRegister({
  days,
  today,
  appointments,
  pending = [],
  unavailability,
  patients,
  practitionerNames,
  showPractitioner,
  selectedId,
  onOpenDay,
  onSelect,
  onBookDay,
  onAttach,
}: {
  days: readonly string[]
  today: string
  appointments: readonly Appointment[]
  /** Online bookings still waiting for a chart: they hold their time like a visit. */
  pending?: readonly StaffBooking[]
  unavailability: readonly RegisterUnavailability[]
  patients: ReadonlyMap<string, Patient>
  practitionerNames: ReadonlyMap<string, string>
  showPractitioner: boolean
  selectedId: string | null
  onOpenDay: (day: string) => void
  onSelect: (appointment: Appointment) => void
  /** Absent for someone who may not book. */
  onBookDay?: (day: string) => void
  /** Absent for someone who may not attach a booking. */
  onAttach?: (booking: StaffBooking) => void
}) {
  return (
    <div className="grid gap-x-4 gap-y-8 md:grid-cols-4 xl:grid-cols-7">
      {days.map((day) => {
        const rows = appointments
          .filter((a) => a.scheduledStart.slice(0, 10) === day)
          .sort(registerOrder(patients, practitionerNames))
        const closed = unavailabilityOnDay(unavailability, day)
        const online = pendingOnDay(pending, day)
        const count = rows.length + online.length
        return (
          <section key={day} aria-label={formatDayLong(day)} className="min-w-0">
            <div className="flex items-start justify-between gap-1 border-b border-line pb-2">
              <button
                type="button"
                onClick={() => onOpenDay(day)}
                aria-label={`${formatWeekdayShort(day)} ${formatDayNumber(day)} ${S.agenda.dayCount(count)}. ${S.agenda.dayCountLabel(formatDayLong(day), count)}`}
                className="rounded-sm text-left"
              >
                <span className="text-xs text-muted">{formatWeekdayShort(day)}</span>
                <br />
                <span className="inline-flex items-center gap-1 text-base font-semibold text-ink tabular-nums">
                  {formatDayNumber(day)}
                  {day === today ? <span aria-hidden className="size-1 rounded-full bg-ink" /> : null}
                </span>
                <br />
                <span className="text-xs text-muted tabular-nums">{S.agenda.dayCount(count)}</span>
              </button>
              {onBookDay ? (
                <IconButton
                  label={`${S.agenda.bookNew}, ${formatDayLong(day)}`}
                  onPress={() => onBookDay(day)}
                >
                  <Plus size={16} aria-hidden />
                </IconButton>
              ) : null}
            </div>
            <ul className="flex flex-col pt-1">
              {closed.map((w) => (
                <li key={w.id} className="flex items-start gap-1 px-2 py-2 text-xs text-muted">
                  <span className="flex h-4 shrink-0 items-center">
                    <CalendarOff size={14} aria-hidden />
                  </span>
                  <span className="min-w-0 break-words">
                    {S.agenda.unavailableRow(w.start.slice(11, 16), w.end.slice(11, 16))}
                    {showPractitioner ? `, ${practitionerNames.get(w.practitionerId) ?? ''}` : ''}
                  </span>
                </li>
              ))}
              {timeline(rows, online).map((item) => {
                if (item.kind === 'pending') {
                  const b = item.booking
                  const clinician = practitionerNames.get(b.practitionerId)
                  return (
                    <li key={`b-${b.id}`}>
                      <button
                        type="button"
                        disabled={!onAttach}
                        onClick={() => onAttach?.(b)}
                        className="grid w-full gap-1 rounded-md px-2 py-2 text-left text-sm transition-colors hover:bg-fill"
                      >
                        <span className="font-semibold text-ink tabular-nums">
                          {b.start.slice(11, 16)}
                        </span>
                        <span className="break-words text-ink">{bookingPatientName(b.identity)}</span>
                        {showPractitioner && clinician ? (
                          <span className="break-words text-xs text-muted">{clinician}</span>
                        ) : null}
                        <span className="text-xs text-warn">
                          <Globe size={14} aria-hidden className="mr-1 inline align-text-bottom" />
                          {S.booking.pendingStatus}
                        </span>
                      </button>
                    </li>
                  )
                }
                const a = item.appointment
                const patient = patients.get(a.patientId)
                const practitioner = a.practitionerId
                  ? practitionerNames.get(a.practitionerId)
                  : undefined
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      aria-current={a.id === selectedId ? 'true' : undefined}
                      onClick={() => onSelect(a)}
                      className={`grid w-full gap-1 rounded-md px-2 py-2 text-left text-sm transition-colors ${
                        a.id === selectedId ? 'bg-fill-strong' : 'hover:bg-fill'
                      }`}
                    >
                      <span className="font-semibold text-ink tabular-nums">
                        {formatTime(a.scheduledStart)}
                      </span>
                      <span className="break-words text-ink">
                        {patient ? formatPatientName(patient) : S.agenda.unknownPatient}
                      </span>
                      {showPractitioner && practitioner ? (
                        <span className="break-words text-xs text-muted">{practitioner}</span>
                      ) : null}
                      <span className="text-xs">
                        <AppointmentStatusMark appointment={a} />
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

type DayItem =
  | { kind: 'appointment'; at: string; appointment: Appointment }
  | { kind: 'pending'; at: string; booking: StaffBooking }

/** A day's appointments and online bookings in one time order; same-time rows keep their order. */
function timeline(appointments: readonly Appointment[], pending: readonly StaffBooking[]): DayItem[] {
  return [
    ...appointments.map((a): DayItem => ({ kind: 'appointment', at: a.scheduledStart, appointment: a })),
    ...pending.map((b): DayItem => ({ kind: 'pending', at: b.start, booking: b })),
  ].sort((x, y) => x.at.localeCompare(y.at))
}
