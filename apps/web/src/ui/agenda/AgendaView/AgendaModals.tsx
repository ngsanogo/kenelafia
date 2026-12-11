import type { StaffBooking } from '@kenelafia/api-contract'
import { AgendaBookingModal } from '../../appointment/AgendaBookingModal'
import { CancelAppointmentModal } from '../../appointment/CancelAppointmentModal'
import {
  RescheduleAppointmentModal,
  type RescheduleDraft,
} from '../../appointment/RescheduleAppointmentModal'
import { slotConflictViews } from '../../appointment/slotConflicts'
import type { AppRuntime } from '@/app/runtime'
import type { Appointment, Patient, User, WaitlistEntry, VisitMotive } from '@kenelafia/domain/entities'
import type { Session } from '@/auth/session'
import { FreedSlotModal } from '../FreedSlotModal'
import { UnavailabilityModal } from '../UnavailabilityModal'
import { AppointmentDetailSheet } from '../AppointmentDetailSheet'
import { AttachBookingModal } from '../BookingAttachPanel'
import type { CalendarView } from './AgendaChrome'
import type { AgendaDetailProps } from './AgendaBoard'

/** Sheets and dialogs owned by the agenda screen. */
export function AgendaModals({
  view,
  wide,
  sheetOpen,
  detailProps,
  onCloseSheet,
  cancelling,
  onCloseCancel,
  onConfirmCancel,
  rescheduling,
  onCloseReschedule,
  onSubmitReschedule,
  booking,
  onCloseBooking,
  onBooked,
  managingUnavailability,
  onCloseUnavailability,
  onUnavailabilityChanged,
  freedSlot,
  onCloseFreedSlot,
  onFreedSlotBooked,
  attaching,
  onCloseAttach,
  onAttached,
  rt,
  session,
  practitioners,
  practitionerNames,
  motives,
  pending,
}: {
  view: CalendarView
  wide: boolean
  sheetOpen: boolean
  detailProps: AgendaDetailProps | null
  onCloseSheet: () => void
  cancelling: Appointment | null
  onCloseCancel: () => void
  onConfirmCancel: (reason: string, wholeSeries: boolean) => void
  rescheduling: { appointment: Appointment; seriesBaselines?: Record<string, string> } | null
  onCloseReschedule: () => void
  onSubmitReschedule: (draft: RescheduleDraft) => Promise<void>
  booking: { date: string; time: string } | null
  onCloseBooking: () => void
  onBooked: () => void
  managingUnavailability: boolean
  onCloseUnavailability: () => void
  onUnavailabilityChanged: () => void
  freedSlot: {
    cancelled: Appointment
    candidates: WaitlistEntry[]
    patients: Map<string, Patient>
  } | null
  onCloseFreedSlot: () => void
  onFreedSlotBooked: () => void
  attaching: StaffBooking | null
  onCloseAttach: () => void
  onAttached: () => void
  rt: AppRuntime
  session: Session
  practitioners: User[]
  practitionerNames: Map<string, string>
  motives: VisitMotive[]
  pending: readonly StaffBooking[]
}) {
  return (
    <>
      {/* A block picked on the week grid, or a row picked on a narrow screen, opens in a sheet. */}
      {detailProps && (view === 'week' || (view === 'day' && !wide && sheetOpen)) ? (
        <AppointmentDetailSheet {...detailProps} onClose={onCloseSheet} />
      ) : null}

      {cancelling ? (
        <CancelAppointmentModal
          appointment={cancelling}
          onClose={onCloseCancel}
          onConfirm={onConfirmCancel}
        />
      ) : null}

      {rescheduling ? (
        <RescheduleAppointmentModal
          appointment={rescheduling.appointment}
          practitioners={practitioners}
          motives={motives}
          onClose={onCloseReschedule}
          onSubmit={(draft) => onSubmitReschedule(draft)}
          onFindConflicts={(date, time, practitionerId, durationMinutes, resourceId) =>
            slotConflictViews(rt, date, time, practitionerId, durationMinutes, resourceId, {
              excludeAppointmentId: rescheduling.appointment.id,
              pending,
            })
          }
        />
      ) : null}

      {booking ? (
        <AgendaBookingModal
          rt={rt}
          session={session}
          practitioners={practitioners}
          pending={pending}
          defaultDate={booking.date}
          defaultTime={booking.time}
          onClose={onCloseBooking}
          onBooked={onBooked}
        />
      ) : null}

      {managingUnavailability ? (
        <UnavailabilityModal
          rt={rt}
          session={session}
          practitioners={practitioners}
          pending={pending}
          onClose={onCloseUnavailability}
          onChanged={onUnavailabilityChanged}
        />
      ) : null}

      {freedSlot ? (
        <FreedSlotModal
          rt={rt}
          session={session}
          cancelled={freedSlot.cancelled}
          candidates={freedSlot.candidates}
          patients={freedSlot.patients}
          practitioners={practitioners}
          pending={pending}
          onClose={onCloseFreedSlot}
          onBooked={onFreedSlotBooked}
        />
      ) : null}

      {attaching ? (
        <AttachBookingModal
          rt={rt}
          session={session}
          siteId={session.ctx.siteId}
          booking={attaching}
          practitionerNames={practitionerNames}
          onClose={onCloseAttach}
          onAttached={onAttached}
        />
      ) : null}
    </>
  )
}
