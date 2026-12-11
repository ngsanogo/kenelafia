import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  CalendarDays,
  Circle,
  CircleCheck,
  DoorOpen,
  Play,
  Stethoscope,
  UserCheck,
  UserX,
} from 'lucide-react'
import { Button, Card, EmptyState, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { listAppointmentsInRange, upcomingAppointments } from '@/repo/appointments'
import { enabledPrograms, getProgram } from '@/clinical/catalog'
import { addCalendarDays, todayLocalIso } from '@/core/clock'
import { formatRecordedDay, formatTime } from '../agenda/agendaFormat'
import { formatPatientName } from '../patient/patientLabels'
import { appointmentTypeLabel } from '../appointment/appointmentLabels'
import { ListSkeleton } from '../common/ListSkeleton'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'

/** How many of the coming days' appointments the home lists under the register. */
const UPCOMING_ROWS = 3

/**
 * The register of today: every appointment of the day in time order, one row per person, with its
 * status in words (planned, arrived at 10:24 and waiting 18 min, done, absent). The waiting room is
 * the "arrived" rows of this table, so a person shows once and carries one action: the desk checks a
 * booked patient in, a clinician starts the visit. A short list of the coming days follows.
 */
export function TodayAppointments({
  rt,
  practitionerNames,
  sitePrograms,
  onOpenPatient,
  onOpenAgenda,
  onStartAppointment,
  onCheckIn,
  onMarkNoShow,
  myUserId,
}: {
  rt: AppRuntime
  practitionerNames: ReadonlyMap<string, string>
  /** The site's enabled programme ids (`site.enabledPrograms`): an arrival starts only into one. */
  sitePrograms: SiteSingleton['enabledPrograms']
  onOpenPatient: (patientId: string) => void
  /** Offered from the empty state when the role may open the agenda. */
  onOpenAgenda?: () => void
  /** Absent for a role that cannot start a consultation: no Start button is offered. */
  onStartAppointment?: (appointment: Appointment, patient: Patient) => void
  /** Desk check-in for today's still-booked slots (Accueillir without opening Agenda). */
  onCheckIn?: (appointment: Appointment) => Promise<void> | void
  /** Mark a past booked slot as no-show from the day register (same permission as the agenda). */
  onMarkNoShow?: (appointment: Appointment) => Promise<void> | void
  /**
   * A clinician who receives patients: the register opens on their own patients, with the whole
   * facility one press away. Absent for the desk and the till, who see everyone's day.
   */
  myUserId?: string
}) {
  const today = todayLocalIso()
  const [scope, setScope] = useState<'mine' | 'all'>(() =>
    myUserId ? (readScope(myUserId) ?? 'mine') : 'all',
  )
  function chooseScope(next: 'mine' | 'all') {
    setScope(next)
    if (myUserId) rememberScope(myUserId, next)
  }
  // Wait durations are live: re-render every minute so "12 min" does not freeze at mount time.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const [actionError, setActionError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const tomorrow = addCalendarDays(today, 1)
    // The day is read whole (hydrated: practitioner and arrival time are sealed); the coming days
    // only need their first few active slots. Horizon is a local calendar day: comparing the
    // wall-clock `scheduledStart` to a UTC instant drops or keeps the wrong slots around midnight.
    const [day, next] = await Promise.all([
      listAppointmentsInRange(rt.db, rt.repos, `${today}T00:00:00`, `${tomorrow}T00:00:00`),
      upcomingAppointments(rt.db, `${tomorrow}T00:00:00`, 20),
    ])
    const horizon = addCalendarDays(today, 7)
    const rows = day.filter((a) => a.status !== 'cancelled')
    const upcoming = next.filter((a) => a.scheduledStart.slice(0, 10) < horizon).slice(0, UPCOMING_ROWS)
    const patients = await hydratePatientsById(
      (id) => rt.repos.patients.get(id),
      [...rows, ...upcoming].map((a) => a.patientId),
    )
    return { rows, upcoming, patients }
  }, [rt, today])
  // `data === null` = loading. A failed read is an alert, never "no appointment today".
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  // A peer workstation's booking or check-in moves the register within one sync cycle.
  useRefreshOnSyncApplied(reload)

  const patients = data?.patients ?? new Map<string, Patient>()
  const enabledIds = new Set(enabledPrograms(sitePrograms).map((p) => p.id as string))
  const mine = (a: Appointment) => scope === 'all' || !myUserId || a.practitionerId === myUserId
  const rows = data ? data.rows.filter(mine) : []
  const upcoming = data ? data.upcoming.filter(mine) : []
  // In the waiting room: arrived, and not yet with the clinician.
  const waiting = rows.filter((a) => a.status === 'checked-in' && !inConsultation(a)).length

  async function checkIn(a: Appointment) {
    if (!onCheckIn) return
    setActionError(null)
    try {
      await onCheckIn(a)
      await reload()
    } catch {
      setActionError(S.errors.generic)
    }
  }

  async function markNoShow(a: Appointment) {
    if (!onMarkNoShow) return
    setActionError(null)
    try {
      await onMarkNoShow(a)
      await reload()
    } catch {
      setActionError(S.errors.generic)
    }
  }

  function start(a: Appointment) {
    const p = patients.get(a.patientId)
    if (p && onStartAppointment) onStartAppointment(a, p)
  }

  return (
    <>
      <Card
        title={S.dashboard.today}
        description={data && rows.length > 0 ? S.dashboard.daySummary(rows.length, waiting) : undefined}
        action={
          myUserId ? (
            <div role="group" aria-label={S.dashboard.scopeLabel} className="flex gap-1">
              {(['mine', 'all'] as const).map((value) => (
                <Button
                  key={value}
                  variant="quiet"
                  aria-pressed={scope === value}
                  className={scope === value ? 'bg-fill-strong font-semibold' : ''}
                  onPress={() => chooseScope(value)}
                >
                  {value === 'mine' ? S.dashboard.scopeMine : S.dashboard.scopeAll}
                </Button>
              ))}
            </div>
          ) : undefined
        }
      >
        {loadError ? (
          <p className="text-sm text-alert" role="alert">
            {loadError}
          </p>
        ) : !data ? (
          <ListSkeleton rows={3} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<CalendarDays size={22} aria-hidden />}
            title={scope === 'mine' && myUserId ? S.dashboard.noTodayMine : S.dashboard.noToday}
            description={S.dashboard.noTodayHint}
            action={
              onOpenAgenda ? <Button onPress={onOpenAgenda}>{S.dashboard.openAgenda}</Button> : null
            }
          />
        ) : (
          <>
            {actionError ? (
              <p className="mb-2 text-sm text-alert" role="alert">
                {actionError}
              </p>
            ) : null}
            <Table caption={S.dashboard.registerCaption} captionHidden>
              <thead>
                <tr>
                  <th scope="col" className={TH_CLASS}>
                    {S.dashboard.colTime}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.dashboard.colPatient}
                  </th>
                  <th scope="col" className={`${TH_CLASS} hidden md:table-cell`}>
                    {S.dashboard.colReason}
                  </th>
                  <th scope="col" className={`${TH_CLASS} hidden md:table-cell`}>
                    {S.dashboard.colClinician}
                  </th>
                  <th scope="col" className={`${TH_CLASS} hidden md:table-cell`}>
                    {S.dashboard.colStatus}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    <span className="sr-only">{S.dashboard.colAction}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  const patient = patients.get(a.patientId)
                  const done = a.status === 'completed' || a.status === 'no-show'
                  const reason = [
                    getProgram(a.programId)?.frLabel ?? a.programId,
                    appointmentTypeLabel(a.appointmentType),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  const clinician = a.practitionerId
                    ? practitionerNames.get(a.practitionerId)
                    : undefined
                  // Start keeps the two rules it had in two lists: a booked slot starts as it did in
                  // "today's slots"; an arrival starts only into a programme the site has enabled, as
                  // it did in the waiting room.
                  const canStart =
                    patient != null &&
                    (a.status === 'booked' || (a.status === 'checked-in' && enabledIds.has(a.programId)))
                  // Both sides are local wall clocks: a UTC instant compared to `scheduledStart`
                  // made a slot late hours early or late, by the zone's offset.
                  const lateBooked = a.status === 'booked' && a.scheduledStart < localWallClock(now)
                  return (
                    <tr key={a.id} className={`${TR_CLASS} ${done ? 'text-muted' : 'text-ink'}`}>
                      <td className={`${TD_CLASS} w-16 font-semibold tabular-nums`}>
                        {formatTime(a.scheduledStart)}
                      </td>
                      <td className={TD_CLASS}>
                        <button
                          type="button"
                          onClick={() => onOpenPatient(a.patientId)}
                          className={`inline-flex min-h-11 items-center text-left break-words underline-offset-2 hover:underline ${
                            done ? 'font-normal' : 'font-semibold'
                          }`}
                        >
                          {patient ? formatPatientName(patient) : S.agenda.unknownPatient}
                        </button>
                        {/* On a phone the other columns sit under the name. */}
                        <span className="block break-words text-muted md:hidden">
                          {[reason, clinician].filter(Boolean).join(' · ')}
                        </span>
                        <span className="mt-1 block md:hidden">
                          <AppointmentStatus appointment={a} now={now} lateBooked={lateBooked} />
                        </span>
                      </td>
                      <td className={`${TD_CLASS} hidden md:table-cell`}>{reason}</td>
                      <td className={`${TD_CLASS} hidden md:table-cell`}>{clinician ?? ''}</td>
                      <td className={`${TD_CLASS} hidden md:table-cell`}>
                        <AppointmentStatus appointment={a} now={now} lateBooked={lateBooked} />
                      </td>
                      <td className={`${TD_CLASS} text-right`}>
                        <div className="flex flex-wrap justify-end gap-1">
                          {onStartAppointment && canStart ? (
                            <Button variant="quiet" onPress={() => start(a)}>
                              <Play size={16} aria-hidden />
                              {inConsultation(a) ? S.dashboard.resumeVisit : S.appointment.startVisit}
                            </Button>
                          ) : onCheckIn && a.status === 'booked' ? (
                            <Button variant="quiet" onPress={() => void checkIn(a)}>
                              <UserCheck size={16} aria-hidden />
                              {S.appointment.checkIn}
                            </Button>
                          ) : null}
                          {onMarkNoShow && lateBooked ? (
                            <Button variant="quiet" onPress={() => void markNoShow(a)}>
                              <UserX size={16} aria-hidden />
                              {S.appointment.markNoShow}
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </Table>
          </>
        )}
      </Card>

      {upcoming.length > 0 ? (
        <Card title={S.dashboard.upcoming}>
          <ul className="flex flex-col">
            {upcoming.map((a) => {
              const patient = patients.get(a.patientId)
              return (
                <li key={a.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2 text-sm">
                  <span className="flex w-28 shrink-0 gap-2 tabular-nums text-muted">
                    <span>{formatRecordedDay(a.scheduledStart)}</span>
                    <span>{formatTime(a.scheduledStart)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenPatient(a.patientId)}
                    className="inline-flex min-h-11 items-center text-left font-semibold break-words text-ink underline-offset-2 hover:underline"
                  >
                    {patient ? formatPatientName(patient) : S.agenda.unknownPatient}
                  </button>
                  <span className="break-words text-muted">
                    {getProgram(a.programId)?.frLabel ?? a.programId}
                  </span>
                </li>
              )
            })}
          </ul>
        </Card>
      ) : null}
    </>
  )
}

/** Status in words with its icon; the tone only repeats what the word says. */
function AppointmentStatus({
  appointment: a,
  now,
  lateBooked,
}: {
  appointment: Appointment
  now: number
  lateBooked: boolean
}) {
  // Arrived and the visit opened: the patient is with the clinician, not waiting.
  if (inConsultation(a)) {
    return (
      <StatusLine icon={<Stethoscope size={16} aria-hidden />} className="font-semibold text-ink">
        {S.dashboard.inConsultation}
      </StatusLine>
    )
  }
  if (a.status === 'checked-in') {
    const arrival = a.checkedInAt ?? a.scheduledStart
    return (
      <StatusLine icon={<DoorOpen size={16} aria-hidden />} className="font-semibold text-ink">
        {S.dashboard.checkedInAt(formatTime(arrival))}
        <span className="block font-normal text-muted tabular-nums">
          {S.waitingRoom.waitingFor(waitedMinutes(arrival, now))}
        </span>
      </StatusLine>
    )
  }
  if (a.status === 'completed') {
    return (
      <StatusLine icon={<CircleCheck size={16} aria-hidden />}>
        {S.appointment.statusCompleted}
      </StatusLine>
    )
  }
  if (a.status === 'no-show') {
    return (
      <StatusLine icon={<UserX size={16} aria-hidden />} className="text-warn">
        {S.appointment.statusNoShow}
      </StatusLine>
    )
  }
  if (lateBooked) {
    return (
      <StatusLine icon={<Circle size={16} aria-hidden />} className="text-warn">
        {S.dashboard.bookedLate}
      </StatusLine>
    )
  }
  return <StatusLine icon={<Circle size={16} aria-hidden />}>{S.appointment.statusBooked}</StatusLine>
}

function StatusLine({
  icon,
  className = '',
  children,
}: {
  icon: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    // The words carry the row's baseline; the icon sits centred on their first line.
    <span className={`inline-flex items-baseline gap-2 ${className}`}>
      <span className="flex h-5 shrink-0 items-center self-start">{icon}</span>
      <span>{children}</span>
    </span>
  )
}

const SCOPE_KEY = 'kenelafia:home-scope:'

/** The register's scope this person chose last on this workstation, if any. */
function readScope(userId: string): 'mine' | 'all' | null {
  try {
    const value = globalThis.localStorage?.getItem(SCOPE_KEY + userId)
    return value === 'mine' || value === 'all' ? value : null
  } catch {
    return null
  }
}

function rememberScope(userId: string, scope: 'mine' | 'all'): void {
  try {
    globalThis.localStorage?.setItem(SCOPE_KEY + userId, scope)
  } catch {
    // Private browsing: the choice lasts this visit only.
  }
}

/** The patient is with the clinician: arrived, and the visit for this appointment is open. */
function inConsultation(a: Pick<Appointment, 'status' | 'encounterId'>): boolean {
  return a.status === 'checked-in' && Boolean(a.encounterId)
}

/** `ms` as a local wall clock (`YYYY-MM-DDTHH:MM:SS`), the convention `scheduledStart` uses. */
function localWallClock(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  )
}

/** Whole minutes since `arrivalIso` (local wall-clock), floored at zero for clock skew. */
function waitedMinutes(arrivalIso: string, nowMs: number): number {
  const arrived = new Date(arrivalIso).getTime()
  if (Number.isNaN(arrived)) return 0
  return Math.max(0, Math.floor((nowMs - arrived) / 60_000))
}
