import { useCallback, useState } from 'react'
import { CalendarPlus } from 'lucide-react'
import { Button, SectionHeading } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { checkInAppointment, cancelAppointment, cancelAppointmentSeries } from '@/repo/appointments'
import { getProgram } from '@/clinical/catalog'
import type { ProgramId } from '@kenelafia/domain/programs'
import { AppointmentActions } from '../../appointment/AppointmentActions'
import { AgendaBookingModal } from '../../appointment/AgendaBookingModal'
import { CancelAppointmentModal } from '../../appointment/CancelAppointmentModal'
import { AppointmentStatusMark } from '@/ui/agenda/AppointmentStatusMark'
import { listBookablePractitioners } from '@/auth/practitioners'
import { todayLocalIso } from '@/core/clock'
import { mayCheckIn } from '@kenelafia/domain/appointmentActs'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadable } from '@/ui/common/useLoadable'

export function AppointmentsPanel({
  rt,
  session,
  patient,
  appointments,
  appointmentsLoadError,
  onReload,
  onStart,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  appointments: Appointment[] | null
  appointmentsLoadError: string | null
  onReload: () => void
  onStart: (appointment: Appointment, patient: Patient, programId: ProgramId) => void
}) {
  const [cancelling, setCancelling] = useState<Appointment | null>(null)
  const [booking, setBooking] = useState(false)
  // What this person may do: the desk books, checks in and cancels; only a clinician starts a visit.
  const canBook = sessionCan(session, 'appointment:write')
  const canStartVisit = sessionCan(session, 'clinical:write')
  const today = todayLocalIso()
  const loadPractitioners = useCallback(
    async () => (canBook ? listBookablePractitioners(rt) : []),
    [rt, canBook],
  )
  const practitioners = useLoadable(loadPractitioners).data
  // To come: still open and not in the past. Everything else — over, cancelled, missed, or open
  // but left behind — is the history, most recent first, each with the word for what became of it.
  const all = appointments ?? []
  const isUpcoming = (a: Appointment) =>
    (a.status === 'booked' || a.status === 'checked-in') && a.scheduledStart.slice(0, 10) >= today
  const upcoming = all.filter(isUpcoming)
  const past = all.filter((a) => !isUpcoming(a)).reverse()

  async function checkIn(a: Appointment) {
    await checkInAppointment(rt.db, rt.repos, a.id, session.ctx)
    onReload()
  }

  // Reason + optional whole-series, via the shared styled modal: a bare `window.confirm` cannot
  // collect the cancellation reason the agenda already captures.
  async function confirmCancel(a: Appointment, reason: string, wholeSeries: boolean) {
    const seriesId = a.seriesId?.trim()
    if (wholeSeries && seriesId) {
      await cancelAppointmentSeries(rt.db, rt.repos, seriesId, a.patientId, session.ctx, {
        reason: reason || undefined,
      })
    } else {
      await cancelAppointment(rt.db, rt.repos, a.id, session.ctx, reason || undefined)
    }
    setCancelling(null)
    onReload()
  }

  return (
    <section className="flex flex-col gap-4">
      <SectionHeading
        title={S.appointment.title}
        action={
          canBook && practitioners ? (
            <Button onPress={() => setBooking(true)}>
              <CalendarPlus size={16} aria-hidden /> {S.appointment.bookForPatient}
            </Button>
          ) : undefined
        }
      />
      {appointmentsLoadError ? (
        <p className="text-sm text-alert" role="alert">
          {appointmentsLoadError}
        </p>
      ) : appointments == null ? (
        <ListSkeleton rows={3} />
      ) : upcoming.length === 0 && past.length === 0 ? (
        <p className="text-sm text-muted">{S.appointment.none}</p>
      ) : (
        <>
          {upcoming.length > 0 ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-ink">{S.appointment.upcoming}</h3>
              <ul className="flex flex-col gap-4">
                {upcoming.map((a) => (
                  <li key={a.id}>
                    <AppointmentRow a={a} />
                    <AppointmentActions
                      appointment={a}
                      onCheckIn={canBook && mayCheckIn(a, today) ? () => void checkIn(a) : undefined}
                      onStart={
                        canStartVisit ? () => onStart(a, patient, a.programId as ProgramId) : undefined
                      }
                      onCancel={canBook ? () => setCancelling(a) : undefined}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {past.length > 0 ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-ink">{S.appointment.past}</h3>
              <ul className="flex flex-col gap-2">
                {past.map((a) => (
                  <li key={a.id}>
                    <AppointmentRow a={a} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}

      {cancelling ? (
        <CancelAppointmentModal
          appointment={cancelling}
          onClose={() => setCancelling(null)}
          onConfirm={(reason, wholeSeries) => void confirmCancel(cancelling, reason, wholeSeries)}
        />
      ) : null}

      {booking && practitioners ? (
        <AgendaBookingModal
          rt={rt}
          session={session}
          practitioners={practitioners}
          patient={patient}
          onClose={() => setBooking(false)}
          onBooked={onReload}
        />
      ) : null}
    </section>
  )
}

/** One appointment: when, what for, and what became of it — "Annulé" is a word, never a silence. */
function AppointmentRow({ a }: { a: Appointment }) {
  const prog = getProgram(a.programId)
  return (
    <div className="text-sm">
      <span className="font-semibold text-ink tabular-nums">
        {formatRecordedDateTime(a.scheduledStart)}
      </span>
      <span className="ml-2 text-muted">{prog?.frLabel ?? a.programId}</span>
      <span className="ml-2">
        <AppointmentStatusMark appointment={a} />
      </span>
      {a.reason ? <p className="mt-1 break-words text-muted">{a.reason}</p> : null}
      {a.status === 'cancelled' && a.cancelReason ? (
        <p className="mt-1 break-words text-muted">{a.cancelReason}</p>
      ) : null}
    </div>
  )
}
