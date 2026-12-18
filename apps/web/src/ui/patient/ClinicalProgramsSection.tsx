import { useCallback, useId, useState } from 'react'
import { Stethoscope } from 'lucide-react'
import { Button, Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { loadSite } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import type { Patient, Pregnancy } from '@kenelafia/domain/entities'
import { enabledPrograms, programsOfferedTo } from '@/clinical/catalog'
import { nowIso } from '@/core/clock'
import type { ProgramDef, ProgramId } from '@kenelafia/domain/programs'
import { createAppointment, createRecurringAppointments } from '@/repo/appointments'
import { defaultPractitionerId, listBookablePractitioners } from '@/auth/practitioners'
import { getCurrentPregnancy } from '@/repo/pregnancy'
import { useLoadable } from '@/ui/common/useLoadable'
import { ROW_ACTION_CLASS } from './registerParts'
import { BookAppointmentModal } from '../appointment/BookAppointmentModal'
import { useBookingMotives } from '@/ui/appointment/useBookingMotives'
import { slotConflictViews } from '../appointment/slotConflicts'
import { usePendingBookings } from '@/ui/agenda/usePendingBookings'

/** Site programmes: start / book stay secondary; the identity band owns the primary action. */
export function ClinicalProgramsSection({
  rt,
  session,
  patient,
  onStartProgram,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  onStartProgram: (programId: ProgramId, pregnancy?: Pregnancy) => void
}) {
  const [booking, setBooking] = useState<ProgramDef | null>(null)
  const { motives, findNextFree } = useBookingMotives(rt)
  // Online bookings hold the slot once the form opens — not on every chart load.
  const { pending } = usePendingBookings(rt, session, booking !== null)
  const rowId = useId()
  // Without the agenda module the session has no `appointment:write`: nothing to book.
  const canBook = sessionCan(session, 'appointment:write')

  const load = useCallback(async () => {
    const [site, bookable, preg] = await Promise.all([
      loadSite(rt.db),
      canBook ? listBookablePractitioners(rt) : [],
      getCurrentPregnancy(rt.db, rt.repos, patient.id),
    ])
    return {
      programs: enabledPrograms(site?.enabledPrograms),
      practitioners: bookable,
      // null = no open pregnancy (not "still loading").
      pregnancy: preg ?? null,
    }
  }, [rt, patient.id, canBook])

  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.programs.loadFailed })

  const findConflicts = useCallback(
    (
      date: string,
      time: string,
      practitionerId: string,
      durationMinutes: number,
      resourceId: string | undefined,
    ) => slotConflictViews(rt, date, time, practitionerId, durationMinutes, resourceId, { pending }),
    [rt, pending],
  )

  if (loadError)
    return <LoadErrorCard title={S.programs.title} message={loadError} onRetry={() => void reload()} />
  if (data == null) return <ListSkeleton rows={3} />

  const { practitioners, pregnancy } = data
  // Sex/age eligibility (`Eligibility`) — e.g. no ANC for a man, no paeds for an adult.
  const programs = programsOfferedTo(data.programs, patient, new Date(nowIso()))

  return (
    <Card title={S.programs.title} icon={<Stethoscope size={16} />}>
      {programs.length === 0 ? (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium text-ink">{S.programs.empty}</p>
          <p className="text-sm text-muted">{S.programs.emptyHint}</p>
        </div>
      ) : (
        <Table caption={S.programs.title} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.programs.colProgram}</th>
              <th className={TH_CLASS}>{S.programs.colSpecialty}</th>
              <th className={TH_CLASS}>
                <span className="sr-only">{S.common.columnActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {programs.map((prog) => {
              const blocked = prog.requiresPregnancy && !pregnancy
              const nameId = `${rowId}-${prog.id}`
              return (
                <tr key={prog.id} className={TR_CLASS}>
                  <td id={nameId} className={`${TD_CLASS} font-medium text-ink`}>
                    {prog.frLabel}
                  </td>
                  <td className={`${TD_CLASS} text-muted`}>
                    {prog.specialty}
                    {blocked ? <span className="block text-xs">{S.encounter.needPregnancy}</span> : null}
                  </td>
                  <td className={TD_CLASS}>
                    {/* Side by side when the row has room; stacked on a tablet held upright, rather
                        than past the edge. The gap makes up for the buttons' negative margins. */}
                    <div className="flex flex-wrap justify-end gap-x-1 gap-y-5">
                      {canBook ? (
                        <Button
                          variant="quiet"
                          className={ROW_ACTION_CLASS}
                          aria-describedby={nameId}
                          onPress={() => setBooking(prog)}
                        >
                          {S.appointment.book}
                        </Button>
                      ) : null}
                      <Button
                        variant="quiet"
                        className={ROW_ACTION_CLASS}
                        aria-describedby={nameId}
                        isDisabled={blocked}
                        onPress={() => onStartProgram(prog.id, pregnancy ?? undefined)}
                      >
                        {S.encounter.new}
                      </Button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      )}

      {booking ? (
        <BookAppointmentModal
          program={booking}
          practitioners={practitioners}
          defaultPractitionerId={defaultPractitionerId(practitioners, session.user.id)}
          onClose={() => setBooking(null)}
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
          }}
        />
      ) : null}
    </Card>
  )
}
