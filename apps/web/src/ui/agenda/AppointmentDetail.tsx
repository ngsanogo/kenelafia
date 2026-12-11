import { useCallback, useState } from 'react'
import { CalendarClock, FolderOpen, Play, UserCheck, UserX, XCircle } from 'lucide-react'
import { minutesBetween } from '@kenelafia/api-contract'
import { mayCheckIn, mayMarkNoShow } from '@kenelafia/domain/appointmentActs'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import { getProgram } from '@/clinical/catalog'
import { S } from '@/i18n'
import { countActivePatientAllergies } from '@/repo/allergies'
import { listPregnancies } from '@/repo/pregnancy'
import { Button, Kbd } from '@/ui/common/primitives'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { PatientIdentityBanner } from '@/ui/patient/PatientIdentityBanner'
import { formatTime } from './agendaFormat'
import { AppointmentStatusMark } from './AppointmentStatusMark'

/** What the band needs beyond the patient row: two soft reads, absent until they answer. */
interface BandFlags {
  hasOngoingPregnancy: boolean
  activeAllergyCount: number
}

/**
 * One appointment and its patient: the shared identity band, the slot, the status, and the acts.
 *
 * One primary act, the one this person came for: a clinician starts the visit; the desk, which
 * cannot, checks the patient in. Everything else is secondary or quiet; cancelling goes through its
 * confirmation dialog (the agenda's), never straight from here.
 */
export function AppointmentDetail({
  rt,
  appointment,
  patient,
  practitionerName,
  disabled = false,
  now,
  onOpenPatient,
  onCheckIn,
  onStart,
  onCancel,
  onNoShow,
  onReschedule,
}: {
  rt: AppRuntime
  appointment: Appointment
  patient?: Patient
  practitionerName?: string
  /** The appointment's programme is not enabled on this workstation: it can be read, not started. */
  disabled?: boolean
  /**
   * The workstation's local "YYYY-MM-DDTHH:mm:ss": a check-in is offered on the visit's day only, a
   * missed visit once its time has come, and the wait is measured against it.
   */
  now: string
  onOpenPatient?: () => void
  onCheckIn?: () => void
  onStart?: () => void
  onCancel?: () => void
  onNoShow?: () => void
  onReschedule?: () => void
}) {
  const [flags, setFlags] = useState<BandFlags | null>(null)
  const patientId = appointment.patientId
  const loadFlags = useCallback(async () => {
    setFlags(null)
    // Soft reads: a missing flag is not a missing appointment, so a failure leaves the band plain.
    const [pregnancies, allergies] = await Promise.all([
      listPregnancies(rt.db, rt.repos, patientId).catch(() => []),
      countActivePatientAllergies(rt.db, rt.repos, patientId).catch(() => 0),
    ])
    setFlags({
      hasOngoingPregnancy: pregnancies.some((p) => p.status === 'ongoing'),
      activeAllergyCount: allergies,
    })
  }, [rt, patientId])
  useLoadEffect(loadFlags)

  const active = appointment.status === 'booked' || appointment.status === 'checked-in'
  const canStart = Boolean(onStart && patient && active && !disabled)
  const canCheckIn = Boolean(onCheckIn && mayCheckIn(appointment, now.slice(0, 10)))
  const canMarkNoShow = Boolean(onNoShow && mayMarkNoShow(appointment, now))
  const program = getProgram(appointment.programId)?.frLabel ?? appointment.programId
  const end = appointment.scheduledEnd ? formatTime(appointment.scheduledEnd) : null
  const waitedMinutes =
    appointment.status === 'checked-in' &&
    appointment.checkedInAt &&
    appointment.checkedInAt.slice(0, 10) === now.slice(0, 10)
      ? minutesBetween(appointment.checkedInAt, now)
      : null

  return (
    <div className="flex flex-col gap-6">
      {patient ? (
        <PatientIdentityBanner
          patient={patient}
          hasOngoingPregnancy={flags?.hasOngoingPregnancy ?? false}
          activeAllergyCount={flags?.activeAllergyCount ?? 0}
          sticky={false}
        />
      ) : (
        <p className="text-lg font-semibold text-ink">{S.agenda.unknownPatient}</p>
      )}

      <section aria-label={S.appointment.title} className="flex flex-col gap-1">
        <p className="text-xl font-semibold text-ink tabular-nums">
          {formatTime(appointment.scheduledStart)}
          {end ? ` – ${end}` : ''}
        </p>
        <p className="text-base text-ink break-words">{program}</p>
        {practitionerName ? <p className="text-sm text-muted">{practitionerName}</p> : null}
        {appointment.reason ? (
          <p className="mt-1 text-sm break-words text-muted">{appointment.reason}</p>
        ) : null}
        <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <AppointmentStatusMark appointment={appointment} />
          {waitedMinutes !== null && waitedMinutes >= 0 ? (
            <span className="text-muted">{S.waitingRoom.waitingFor(waitedMinutes)}</span>
          ) : null}
        </p>
      </section>

      {canStart ||
      canCheckIn ||
      onOpenPatient ||
      (active && (onReschedule || canMarkNoShow || onCancel)) ? (
        <div className="flex flex-col gap-2">
          {canStart ? (
            <Button
              variant="primary"
              size="lg"
              className="justify-between"
              onPress={onStart}
              aria-keyshortcuts="Enter"
            >
              <span className="inline-flex items-center gap-2">
                <Play size={16} aria-hidden />
                {S.appointment.startVisit}
              </span>
              <Kbd decorative>{S.agenda.keyEnter}</Kbd>
            </Button>
          ) : null}
          {canCheckIn ? (
            <Button
              variant={canStart ? 'secondary' : 'primary'}
              size={canStart ? 'md' : 'lg'}
              className="justify-between"
              onPress={onCheckIn}
            >
              <span className="inline-flex items-center gap-2">
                <UserCheck size={16} aria-hidden />
                {S.appointment.checkIn}
              </span>
              {canStart ? null : <Kbd decorative>{S.agenda.keyEnter}</Kbd>}
            </Button>
          ) : null}
          {onOpenPatient ? (
            <Button className="justify-start" onPress={onOpenPatient}>
              <FolderOpen size={16} aria-hidden />
              {S.agenda.openChart}
            </Button>
          ) : null}
          {active && (onReschedule || canMarkNoShow || onCancel) ? (
            <div className="mt-2 flex flex-col">
              {appointment.status === 'booked' && onReschedule ? (
                <Button variant="quiet" className="justify-start" onPress={onReschedule}>
                  <CalendarClock size={16} aria-hidden />
                  {S.appointment.reschedule}
                </Button>
              ) : null}
              {canMarkNoShow ? (
                <Button variant="quiet" className="justify-start" onPress={onNoShow}>
                  <UserX size={16} aria-hidden />
                  {S.appointment.markNoShow}
                </Button>
              ) : null}
              {onCancel ? (
                <Button variant="quiet" className="justify-start text-alert" onPress={onCancel}>
                  <XCircle size={16} aria-hidden />
                  {S.appointment.cancel}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
