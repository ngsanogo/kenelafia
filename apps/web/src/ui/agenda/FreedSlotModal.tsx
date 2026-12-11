import { useState } from 'react'
import { Button, ModalShell } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Appointment, Patient, User, WaitlistEntry } from '@kenelafia/domain/entities'
import type { StaffBooking } from '@kenelafia/api-contract'
import { getProgram } from '@/clinical/catalog'
import { formatPatientName } from '@kenelafia/domain/patientDisplay'
import { BookAppointmentModal } from '../appointment/BookAppointmentModal'
import { useBookingMotives } from '../appointment/useBookingMotives'
import { slotConflictViews } from '../appointment/slotConflicts'
import { bookWaitlistEntry } from './WaitlistPanel'
import { formatDayLong, formatTime } from './agendaFormat'
import { defaultPractitionerId } from '@/auth/practitioners'

/** How many waiting candidates a freed slot proposes — the queue view shows the rest. */
const MAX_PROPOSED = 5

/**
 * Rescheduling on cancellation: a just-cancelled appointment frees a slot, and the waiting entries
 * able to take it are proposed — a human books or dismisses, nothing is automatic.
 * Candidates arrive already matched and ranked (`waitlistCandidatesForSlot`); picking one opens the
 * ordinary booking form pre-filled with the freed slot, so the usual conflict warnings and the
 * unavailability hard-block apply to the replacement booking unchanged.
 */
export function FreedSlotModal({
  rt,
  session,
  cancelled,
  candidates,
  patients,
  practitioners,
  pending,
  onClose,
  onBooked,
}: {
  rt: AppRuntime
  session: Session
  /** The appointment whose cancellation freed the slot. */
  cancelled: Appointment
  candidates: readonly WaitlistEntry[]
  patients: ReadonlyMap<string, Patient>
  practitioners: readonly User[]
  /** Online bookings still waiting for a chart: they hold their time. */
  pending?: readonly StaffBooking[]
  onClose: () => void
  onBooked: () => void
}) {
  const [picked, setPicked] = useState<WaitlistEntry | null>(null)
  const pickedProgram = picked ? getProgram(picked.programId) : undefined
  const { motives } = useBookingMotives(rt)

  if (picked && pickedProgram) {
    return (
      <BookAppointmentModal
        program={pickedProgram}
        practitioners={practitioners}
        defaultPractitionerId={defaultPractitionerId(
          practitioners,
          session.user.id,
          cancelled.practitionerId,
        )}
        defaultDate={cancelled.scheduledStart.slice(0, 10)}
        defaultTime={cancelled.scheduledStart.slice(11, 16)}
        defaultAppointmentType={picked.appointmentType}
        defaultMotiveId={picked.motiveId}
        onClose={() => setPicked(null)}
        onFindConflicts={(date, time, practitionerId, durationMinutes, resourceId) =>
          slotConflictViews(rt, date, time, practitionerId, durationMinutes, resourceId, { pending })
        }
        motives={motives}
        onSubmit={async (draft) => {
          await bookWaitlistEntry(rt, session, picked, draft)
          onBooked()
        }}
      />
    )
  }

  const slotLabel = `${formatDayLong(cancelled.scheduledStart.slice(0, 10))} ${formatTime(
    cancelled.scheduledStart,
  )}`

  return (
    <ModalShell
      onClose={onClose}
      title={S.waitlist.freedSlotTitle}
      description={S.waitlist.freedSlotBody(slotLabel)}
    >
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col gap-1">
          {candidates.slice(0, MAX_PROPOSED).map((e) => {
            const patient = patients.get(e.patientId)
            const program = getProgram(e.programId)
            return (
              <li key={e.id}>
                {/* eslint-disable-next-line jsx-a11y/control-has-associated-label -- the button IS labelled: it
                    contains the patient name and the programme line below. The rule cannot see through two
                    levels of JSX expression, and an `aria-label` here would REPLACE that richer announcement
                    with a shorter one. */}
                <button
                  type="button"
                  onClick={() => setPicked(e)}
                  disabled={program == null}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-left text-sm hover:border-ink hover:bg-fill disabled:opacity-50"
                >
                  <span className="min-w-0">
                    <span className="block break-words font-medium text-ink">
                      {patient ? formatPatientName(patient) : S.agenda.unknownPatient}
                    </span>
                    <span className="block break-words text-xs text-muted">
                      {[program?.frLabel ?? e.programId, e.note].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
        <Button variant="secondary" onPress={onClose}>
          {S.waitlist.freedSlotIgnore}
        </Button>
      </div>
    </ModalShell>
  )
}
