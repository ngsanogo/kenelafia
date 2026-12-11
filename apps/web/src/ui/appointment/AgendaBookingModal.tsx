import { useCallback, useState } from 'react'
import { ArrowLeft, CalendarPlus, ChevronRight, Search } from 'lucide-react'
import { ModalShell } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { loadSite } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient, User } from '@kenelafia/domain/entities'
import type { StaffBooking } from '@kenelafia/api-contract'
import { enabledPrograms } from '@/clinical/catalog'
import type { ProgramDef } from '@kenelafia/domain/programs'
import { createAppointment, createRecurringAppointments } from '@/repo/appointments'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { BookAppointmentModal } from './BookAppointmentModal'
import { useBookingMotives } from './useBookingMotives'
import { slotConflictViews } from './slotConflicts'
import { usePatientQuickSearch } from '@/ui/patient/usePatientQuickSearch'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { usePendingBookings } from '@/ui/agenda/usePendingBookings'
import { defaultPractitionerId } from '@/auth/practitioners'

/**
 * Book an appointment from the agenda, or from a chart: pick a patient (skipped when the chart gives
 * one), then the shared {@link BookAppointmentModal}, pre-filled with the clicked slot's date/time.
 * A facility with visit motives books a motive, as the public page does, and the motive decides the
 * clinical programme: the desk is never asked for one. Before motives exist, the
 * programme is picked in a step of its own.
 */
export function AgendaBookingModal({
  rt,
  session,
  practitioners,
  patient: chartPatient,
  pending,
  defaultDate,
  defaultTime,
  onClose,
  onBooked,
}: {
  rt: AppRuntime
  session: Session
  practitioners: readonly User[]
  /** The chart's patient: the booking starts with them chosen. */
  patient?: Patient
  /**
   * Online bookings still waiting for a chart: they hold their time. The agenda hands
   * over the list it shows; opened from a chart, the form asks the server itself.
   */
  pending?: readonly StaffBooking[]
  defaultDate?: string
  defaultTime?: string
  onClose: () => void
  onBooked: () => void
}) {
  const [patient, setPatient] = useState<Patient | null>(chartPatient ?? null)
  const [program, setProgram] = useState<ProgramDef | null>(null)
  const [programs, setPrograms] = useState<ProgramDef[]>([])
  const [query, setQuery] = useState('')
  const results = usePatientQuickSearch(rt, query)
  const { motives, ready: motivesRead, findNextFree } = useBookingMotives(rt)
  const asked = usePendingBookings(rt, session, pending === undefined)
  const held = pending ?? asked.pending
  const byMotive = motivesRead && motives.length > 0

  const loadEnabledPrograms = useCallback(async () => {
    const site = await loadSite(rt.db)
    setPrograms(enabledPrograms(site?.enabledPrograms))
  }, [rt])

  useLoadEffect(loadEnabledPrograms)

  const findConflicts = useCallback(
    (
      date: string,
      time: string,
      practitionerId: string,
      durationMinutes: number,
      resourceId: string | undefined,
    ) =>
      slotConflictViews(rt, date, time, practitionerId, durationMinutes, resourceId, { pending: held }),
    [rt, held],
  )

  // The patient chosen (and the programme, before motives) → the shared booking form, pre-filled
  // with the clicked slot.
  if (patient && (program || byMotive)) {
    return (
      <BookAppointmentModal
        program={program ?? undefined}
        practitioners={practitioners}
        defaultPractitionerId={defaultPractitionerId(practitioners, session.user.id)}
        defaultDate={defaultDate}
        defaultTime={defaultTime}
        onClose={onClose}
        onFindConflicts={findConflicts}
        motives={motives}
        onFindNextFree={findNextFree}
        onSubmit={async (draft) => {
          const input = {
            patientId: patient.id,
            programId: draft.programId,
            scheduledStart: `${draft.date}T${draft.time}:00`,
            durationMinutes: draft.durationMinutes,
            appointmentType: draft.appointmentType,
            motiveId: draft.motiveId,
            reason: draft.reason,
            practitionerId: draft.practitionerId,
            resourceId: draft.resourceId,
          }
          if (draft.recurrence) {
            await createRecurringAppointments(rt.db, rt.repos, input, draft.recurrence, session.ctx)
          } else {
            await createAppointment(rt.db, rt.repos, input, session.ctx)
          }
          onBooked()
        }}
      />
    )
  }

  return (
    <ModalShell
      onClose={onClose}
      title={S.appointment.new}
      description={patient ? formatPatientName(patient) : S.agenda.bookPickPatient}
    >
      {!patient ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 rounded-md border border-line bg-surface px-3">
            <Search size={16} className="shrink-0 text-muted" aria-hidden />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={S.agenda.searchPatient}
              autoFocus
              aria-label={S.agenda.bookPickPatient}
              className="w-full bg-transparent py-2 text-base text-ink outline-none"
            />
          </div>
          {results.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {results.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => setPatient(p)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-left text-sm hover:border-ink hover:bg-fill"
                  >
                    <span className="break-words text-ink">{formatPatientName(p)}</span>
                    <ChevronRight size={15} className="shrink-0 text-muted" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : !motivesRead ? (
        // Whether the facility books by motive is not known yet: no programme list to flash.
        <ListSkeleton rows={3} />
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium text-ink">{S.agenda.bookPickProgram}</p>
          {programs.length === 0 ? (
            <p className="text-sm text-muted">{S.agenda.noProgramEnabled}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {programs.map((prog) => (
                <li key={prog.id}>
                  <button
                    type="button"
                    onClick={() => setProgram(prog)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-left hover:border-ink hover:bg-fill"
                  >
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-medium text-ink">
                        {prog.frLabel}
                      </span>
                      <span className="block break-words text-xs text-muted">{prog.specialty}</span>
                    </span>
                    <CalendarPlus size={15} className="shrink-0 text-ink" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {chartPatient ? null : (
            <button
              type="button"
              onClick={() => setPatient(null)}
              className="inline-flex items-center gap-1 self-start text-sm text-muted hover:text-ink"
            >
              <ArrowLeft size={14} aria-hidden /> {S.common.back}
            </button>
          )}
        </div>
      )}
    </ModalShell>
  )
}
