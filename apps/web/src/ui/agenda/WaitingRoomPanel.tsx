import { useCallback, useEffect, useState } from 'react'
import { Hourglass, Play } from 'lucide-react'
import { Button, EmptyState, Table, TD_CLASS, TH_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import type { AppRuntime } from '@/app/runtime'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import { listWaitingRoom } from '@/repo/appointments'
import { loadSite } from '@/app/runtime'
import { enabledPrograms, getProgram } from '@/clinical/catalog'
import type { ProgramId } from '@kenelafia/domain/programs'
import { todayLocalIso } from '@/core/clock'
import { formatPatientName } from '@kenelafia/domain/patientDisplay'
import { appointmentTypeLabel } from '@/ui/appointment/appointmentLabels'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { listMotives, resolveMotive } from '@/repo/visitMotives'
import { formatTime } from './agendaFormat'
import { ListSkeleton } from '@/ui/common/ListSkeleton'

/**
 * Waiting-room display: who has arrived and is not yet in consultation, first arrived first.
 * The list IS `status === 'checked-in'` — check-in (agenda) puts a patient here, starting the visit
 * (which completes the appointment) removes them. No new state is stored beyond `checkedInAt`.
 * A register like the day's, one column per question the room asks: since when, for how
 * long, who, for what, with whom. A clinician starts the visit of the patients waiting for them.
 */
export function WaitingRoomPanel({
  rt,
  practitionerNames,
  currentUserId,
  onOpenPatient,
  onStart,
}: {
  rt: AppRuntime
  practitionerNames: ReadonlyMap<string, string>
  /** The signed-in person: a clinician starts the visits waiting for them, not a colleague's. */
  currentUserId: string
  onOpenPatient: (patientId: string) => void
  /** Absent for a role that cannot start a consultation: the row then offers no Start button. */
  onStart?: (appointment: Appointment, patient: Patient, programId: ProgramId) => void
}) {
  // Wait durations are live: re-render every minute so "12 min" does not freeze at mount time.
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const load = useCallback(async () => {
    const [waiting, site, motives] = await Promise.all([
      listWaitingRoom(rt.db, rt.repos, todayLocalIso()),
      loadSite(rt.db),
      listMotives(rt.repos, { includeArchived: true }),
    ])
    const patients = await hydratePatientsById(
      (id) => rt.repos.patients.get(id),
      waiting.map((a) => a.patientId),
    )
    const enabledIds = new Set(enabledPrograms(site?.enabledPrograms).map((p) => p.id))
    return { rows: waiting, patients, enabledIds, motives }
  }, [rt])

  // A failed read is an alert, never "nobody is waiting".
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  useRefreshOnSyncApplied(() => void reload())

  if (loadError) {
    return (
      <p className="text-sm text-alert" role="alert">
        {loadError}
      </p>
    )
  }
  if (data == null) return <ListSkeleton rows={3} />
  const { rows, patients, enabledIds, motives } = data
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<Hourglass size={22} aria-hidden />}
        title={S.waitingRoom.empty}
        description={S.waitingRoom.emptyHint}
      />
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">{S.waitingRoom.count(rows.length)}</p>
      <Table caption={S.waitingRoom.title} captionHidden>
        <thead>
          <tr>
            <th scope="col" className={`${TH_CLASS} w-20`}>
              {S.waitingRoom.colArrived}
            </th>
            <th scope="col" className={TH_CLASS}>
              {S.waitingRoom.colWait}
            </th>
            <th scope="col" className={TH_CLASS}>
              {S.agenda.colPatient}
            </th>
            <th scope="col" className={`${TH_CLASS} hidden md:table-cell`}>
              {S.agenda.colReason}
            </th>
            <th scope="col" className={`${TH_CLASS} hidden md:table-cell`}>
              {S.agenda.colPractitioner}
            </th>
            {onStart ? (
              <th scope="col" className={TH_CLASS}>
                <span className="sr-only">{S.appointment.startVisit}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const patient = patients.get(a.patientId)
            const arrival = a.checkedInAt ?? a.scheduledStart
            const motive =
              resolveMotive(a, motives)?.label ??
              getProgram(a.programId)?.frLabel ??
              appointmentTypeLabel(a.appointmentType)
            const practitioner = a.practitionerId ? practitionerNames.get(a.practitionerId) : undefined
            // Theirs, or nobody's yet: a colleague's patient waits for the colleague.
            const mine = a.practitionerId == null || a.practitionerId === currentUserId
            const canStart = patient != null && enabledIds.has(a.programId as ProgramId)
            return (
              <tr key={a.id} className="transition-colors hover:bg-fill">
                <td className={`${TD_CLASS} font-semibold tabular-nums`}>{formatTime(arrival)}</td>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums`}>
                  {S.waitingRoom.waitingFor(waitedMinutes(arrival, now))}
                </td>
                <td className={TD_CLASS}>
                  <button
                    type="button"
                    onClick={() => onOpenPatient(a.patientId)}
                    className="rounded-sm text-left text-base font-semibold break-words text-ink underline-offset-2 hover:underline"
                  >
                    {patient ? formatPatientName(patient) : S.agenda.unknownPatient}
                  </button>
                  {/* On a phone the motive and the clinician sit under the name. */}
                  <span className="block text-sm break-words text-muted md:hidden">
                    {[motive, practitioner].filter(Boolean).join(', ')}
                  </span>
                </td>
                <td className={`${TD_CLASS} hidden break-words md:table-cell`}>{motive}</td>
                <td className={`${TD_CLASS} hidden break-words md:table-cell`}>{practitioner ?? ''}</td>
                {onStart ? (
                  <td className={`${TD_CLASS} text-right`}>
                    {mine ? (
                      <Button
                        variant="quiet"
                        isDisabled={!canStart}
                        onPress={() => {
                          if (patient) onStart(a, patient, a.programId as ProgramId)
                        }}
                      >
                        <Play size={16} aria-hidden />
                        {S.appointment.startVisit}
                      </Button>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            )
          })}
        </tbody>
      </Table>
    </div>
  )
}

/** Whole minutes since `arrivalIso` (local wall-clock), floored at zero for clock skew. */
function waitedMinutes(arrivalIso: string, nowMs: number): number {
  const arrived = new Date(arrivalIso).getTime()
  if (Number.isNaN(arrived)) return 0
  return Math.max(0, Math.floor((nowMs - arrived) / 60_000))
}
