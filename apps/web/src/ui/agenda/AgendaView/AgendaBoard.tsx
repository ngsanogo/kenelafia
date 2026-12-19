import { CalendarPlus } from 'lucide-react'
import type { StaffBooking } from '@kenelafia/api-contract'
import { Button, EmptyState, Kbd } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Appointment, Patient, User } from '@kenelafia/domain/entities'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { Session } from '@/auth/session'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { WaitingRoomPanel } from '../WaitingRoomPanel'
import { WaitlistPanel } from '../WaitlistPanel'
import { DayRegister, type RegisterUnavailability } from '../DayRegister'
import { WeekRegister } from '../WeekRegister'
import { AppointmentDetail } from '../AppointmentDetail'
import type { CalendarView } from './AgendaChrome'

export type AgendaDetailProps = {
  rt: AppRuntime
  appointment: Appointment
  patient: Patient | undefined
  practitionerName: string | undefined
  disabled: boolean
  now: string
  onOpenPatient: () => void
  onCheckIn?: () => void
  onStart?: () => void
  onCancel?: () => void
  onNoShow?: () => void
  onReschedule?: () => void
}

/** Waiting room, waitlist, week grid or day register (with optional detail aside). */
export function AgendaBoard({
  view,
  loading,
  loadError,
  hasData,
  wide,
  canBook,
  canStartVisit,
  rt,
  session,
  practitioners,
  practitionerNames,
  patients,
  motiveNames,
  showPractitioner,
  days,
  today,
  filteredRows,
  shownPending,
  shownUnavailability,
  dayRows,
  dayPending,
  dayUnavailability,
  selectedAppt,
  detailProps,
  nowOnDay,
  pending,
  onOpenPatient,
  onStartAppointment,
  onChanged,
  onOpenDay,
  onSelectWeek,
  onBookDay,
  onBookSelectedDay,
  onAttach,
  onSelectDay,
  onActivate,
}: {
  view: CalendarView
  loading: boolean
  loadError: string | null
  hasData: boolean
  wide: boolean
  canBook: boolean
  canStartVisit: boolean
  rt: AppRuntime
  session: Session
  practitioners: User[]
  practitionerNames: Map<string, string>
  patients: Map<string, Patient>
  motiveNames: Map<string, string>
  showPractitioner: boolean
  days: string[]
  today: string
  filteredRows: Appointment[]
  shownPending: readonly StaffBooking[]
  shownUnavailability: RegisterUnavailability[]
  dayRows: Appointment[]
  dayPending: readonly StaffBooking[]
  dayUnavailability: RegisterUnavailability[]
  selectedAppt: Appointment | null
  detailProps: AgendaDetailProps | null
  nowOnDay: string | null
  pending: readonly StaffBooking[]
  onOpenPatient: (patientId: string) => void
  onStartAppointment?: (appointment: Appointment, patient: Patient, programId: ProgramId) => void
  onChanged: () => void
  onOpenDay: (day: string) => void
  onSelectWeek: (a: Appointment) => void
  onBookDay?: (day: string) => void
  onBookSelectedDay: () => void
  onAttach?: (booking: StaffBooking) => void
  onSelectDay: (a: Appointment) => void
  onActivate: (a: Appointment) => void
}) {
  if (view === 'waiting') {
    return (
      <WaitingRoomPanel
        rt={rt}
        practitionerNames={practitionerNames}
        currentUserId={session.user.id}
        onOpenPatient={onOpenPatient}
        onStart={canStartVisit ? onStartAppointment : undefined}
      />
    )
  }
  if (view === 'waitlist') {
    return (
      <WaitlistPanel
        rt={rt}
        session={session}
        practitioners={practitioners}
        pending={pending}
        onChanged={onChanged}
      />
    )
  }
  // No register and no grid over a week that could not be read: its free-looking slots would
  // invite a booking on top of appointments nobody can see. A failed RE-read keeps the last
  // rows this week read successfully, under the alert.
  if (loadError && !hasData) return null
  if (view === 'week') {
    return loading ? (
      <ListSkeleton rows={6} />
    ) : (
      <WeekRegister
        days={days}
        today={today}
        appointments={filteredRows}
        pending={shownPending}
        unavailability={shownUnavailability}
        patients={patients}
        practitionerNames={practitionerNames}
        showPractitioner={showPractitioner}
        selectedId={selectedAppt?.id ?? null}
        onOpenDay={onOpenDay}
        onSelect={onSelectWeek}
        onBookDay={onBookDay}
        onAttach={onAttach}
      />
    )
  }
  return (
    <div className="grid items-start gap-8 min-[1200px]:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="min-w-0">
        {loading ? (
          <ListSkeleton rows={6} />
        ) : dayRows.length === 0 && dayPending.length === 0 && dayUnavailability.length === 0 ? (
          <EmptyState
            title={S.agenda.emptyDay}
            description={S.agenda.emptyDayHint}
            action={
              canBook ? (
                <Button onPress={onBookSelectedDay}>
                  <CalendarPlus size={16} aria-hidden /> {S.agenda.bookNew}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <DayRegister
            appointments={dayRows}
            pending={dayPending}
            unavailability={dayUnavailability}
            patients={patients}
            practitionerNames={practitionerNames}
            motiveNames={motiveNames}
            showPractitioner={showPractitioner}
            selectedId={selectedAppt?.id ?? null}
            now={nowOnDay}
            onSelect={onSelectDay}
            onActivate={onActivate}
            onAttach={onAttach}
          />
        )}
      </div>
      {wide ? (
        <aside aria-label={S.appointment.title} className="sticky top-6 flex flex-col gap-6">
          {detailProps ? (
            <AppointmentDetail {...detailProps} />
          ) : (
            <p className="text-sm text-muted">{S.agenda.noSelection}</p>
          )}
          {dayRows.length > 0 ? (
            <p className="flex flex-wrap items-center gap-1 text-xs text-muted">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> {S.agenda.hintMove}, <Kbd>{S.agenda.keyEnter}</Kbd> {S.agenda.hintOpen},{' '}
              <Kbd>{S.agenda.keyNew}</Kbd> {S.agenda.hintNew}, <Kbd>{S.agenda.keyToday}</Kbd>{' '}
              {S.agenda.hintToday}
            </p>
          ) : null}
        </aside>
      ) : null}
    </div>
  )
}
