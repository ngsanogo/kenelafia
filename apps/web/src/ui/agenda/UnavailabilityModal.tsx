import { useCallback, useState } from 'react'
import { addMinutes, type StaffBooking } from '@kenelafia/api-contract'
import { Alert, Button, Field, ModalShell, NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { PractitionerUnavailability, UnavailabilityReason, User } from '@kenelafia/domain/entities'
import { findSlotConflicts } from '@kenelafia/domain/appointmentSlot'
import { listAppointmentsInRange } from '@/repo/appointments'
import { bookingPatientName, pendingConflicts } from '@/booking/pendingBookings'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { useLoadable } from '@/ui/common/useLoadable'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { appointmentStatusLabel } from '@/ui/appointment/appointmentLabels'
import {
  activeUnavailabilityRows,
  cancelUnavailability,
  declareUnavailability,
} from '@/repo/practitionerUnavailability'
import { todayLocalIso } from '@/core/clock'
import { roleLabel } from '@/auth/roleLabel'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { formatDayLong, formatDayMedium, formatTime } from './agendaFormat'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'

const REASONS: readonly UnavailabilityReason[] = ['leave', 'on-call', 'training', 'other']

/** A visit a declared absence would leave without its clinician. */
interface CoveredVisit {
  key: string
  at: string
  who: string
  what: string
}

/** UI chrome label for a window's reason — same pattern as `appointmentTypeLabel`. */
function unavailabilityReasonLabel(reason: UnavailabilityReason | undefined): string {
  switch (reason) {
    case 'leave':
      return S.unavailability.reasonLeave
    case 'on-call':
      return S.unavailability.reasonOnCall
    case 'training':
      return S.unavailability.reasonTraining
    case 'other':
      return S.unavailability.reasonOther
    default:
      return ''
  }
}

/**
 * Declare / cancel practitioner unavailability windows. The write path already
 * enforces the hard booking refusal; this screen is the missing management surface. Only the free
 * text `note` is sealed — the list shows the cleartext axes even before hydration, but rows are
 * hydrated anyway so the note is visible to whoever manages the windows.
 */
export function UnavailabilityModal({
  rt,
  session,
  practitioners,
  pending = [],
  onClose,
  onChanged,
}: {
  rt: AppRuntime
  session: Session
  practitioners: readonly User[]
  /** Online bookings still waiting for a chart: an absence over one is warned like a visit. */
  pending?: readonly StaffBooking[]
  onClose: () => void
  /** Called after any successful declare/cancel so the agenda refreshes its shading. */
  onChanged: () => void
}) {
  const fallbackId = practitioners[0]?.id ?? session.user.id
  const [practitionerId, setPractitionerId] = useState(
    practitioners.some((p) => p.id === session.user.id) ? session.user.id : fallbackId,
  )
  const [windows, setWindows] = useState<PractitionerUnavailability[] | null>(null)
  const [startDate, setStartDate] = useState(todayLocalIso())
  const [startTime, setStartTime] = useState('08:00')
  const [endDate, setEndDate] = useState(todayLocalIso())
  const [endTime, setEndTime] = useState('18:00')
  const [reason, setReason] = useState<UnavailabilityReason>('leave')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmingCancelId, setConfirmingCancelId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const raw = await activeUnavailabilityRows(rt.db, practitionerId)
    const hydrated = await rt.repos.practitionerUnavailabilities.hydrateRows(raw)
    const rows = hydrated
      .filter((w): w is PractitionerUnavailability => w != null)
      .sort((a, b) => (a.start < b.start ? -1 : 1))
    setWindows(rows)
  }, [rt, practitionerId])

  useLoadEffect(load)

  // What the window being typed covers, before it is declared: the clinician's visits still holding
  // their slot — patients already in the waiting room included — and their online bookings. An
  // absence does not cancel them; the desk has to call each patient.
  const windowStart = `${startDate}T${startTime}:00`
  const windowEnd = `${endDate}T${endTime}:00`
  const loadCovered = useCallback(async (): Promise<CoveredVisit[]> => {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(windowStart) || !(windowStart < windowEnd)) return []
    // A day earlier: a visit that began before the window still runs into it.
    const near = await listAppointmentsInRange(
      rt.db,
      rt.repos,
      addMinutes(windowStart, -24 * 60),
      windowEnd,
    )
    const visits = findSlotConflicts({ practitionerId, start: windowStart, end: windowEnd }, near)
    const patients = await hydratePatientsById(
      (id) => rt.repos.patients.get(id),
      visits.map((a) => a.patientId),
    )
    return [
      ...visits.map((a) => {
        const patient = patients.get(a.patientId)
        return {
          key: a.id,
          at: a.scheduledStart,
          who: patient ? formatPatientName(patient) : S.agenda.unknownPatient,
          what:
            a.status === 'checked-in' && a.checkedInAt
              ? S.agenda.checkedInAt(formatTime(a.checkedInAt))
              : appointmentStatusLabel(a.status),
        }
      }),
      ...pendingConflicts(pending, practitionerId, windowStart, windowEnd).map((b) => ({
        key: b.id,
        at: b.start,
        who: bookingPatientName(b.identity),
        what: S.booking.pendingRow,
      })),
    ].sort((a, b) => a.at.localeCompare(b.at))
  }, [rt, practitionerId, windowStart, windowEnd, pending])
  const coveredRead = useLoadable(loadCovered, { fallbackMessage: S.unavailability.coversCheckFailed })
  const covered = coveredRead.data ?? []

  async function declare() {
    setBusy(true)
    setError(null)
    try {
      await declareUnavailability(
        rt.db,
        rt.repos,
        {
          practitionerId,
          start: `${startDate}T${startTime}:00`,
          end: `${endDate}T${endTime}:00`,
          reason,
          note: note.trim() || undefined,
        },
        session.ctx,
      )
      setNote('')
      await load()
      onChanged()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  async function cancelWindow(id: string) {
    setBusy(true)
    setError(null)
    try {
      await cancelUnavailability(rt.db, rt.repos, id, session.ctx)
      setConfirmingCancelId(null)
      await load()
      onChanged()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalShell
      onClose={onClose}
      title={S.unavailability.title}
      description={S.unavailability.subtitle}
      size="lg"
    >
      <div className="flex flex-col gap-4">
        {practitioners.length > 1 ? (
          <NativeSelect
            label={S.appointment.practitioner}
            value={practitionerId}
            onChange={(e) => {
              setPractitionerId(e.target.value)
              setConfirmingCancelId(null)
            }}
          >
            {practitioners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({roleLabel(p.role)})
              </option>
            ))}
          </NativeSelect>
        ) : null}

        {windows == null ? (
          <ListSkeleton rows={2} />
        ) : windows.length === 0 ? (
          <p className="text-sm text-muted">{S.unavailability.empty}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
            {windows.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink">{windowLabel(w)}</p>
                  <p className="break-words text-xs text-muted">
                    {[unavailabilityReasonLabel(w.reason), w.note].filter(Boolean).join(' · ')}
                  </p>
                </div>
                {confirmingCancelId === w.id ? (
                  <Button
                    variant="danger"
                    className="px-3 py-1 text-sm"
                    isDisabled={busy}
                    onPress={() => void cancelWindow(w.id)}
                  >
                    {S.unavailability.confirmCancel}
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    className="px-3 py-1 text-sm"
                    isDisabled={busy}
                    onPress={() => setConfirmingCancelId(w.id)}
                  >
                    {S.unavailability.cancelWindow}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        <form
          className="flex flex-col gap-3 rounded-md border border-line bg-fill p-3"
          onSubmit={(e) => {
            e.preventDefault()
            void declare()
          }}
        >
          <p className="text-sm font-medium text-ink">{S.unavailability.declare}</p>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label={S.unavailability.startDate}
              value={startDate}
              onChange={setStartDate}
              type="date"
              isRequired
            />
            <Field
              label={S.unavailability.startTime}
              value={startTime}
              onChange={setStartTime}
              type="time"
              isRequired
            />
            <Field
              label={S.unavailability.endDate}
              value={endDate}
              onChange={setEndDate}
              type="date"
              isRequired
            />
            <Field
              label={S.unavailability.endTime}
              value={endTime}
              onChange={setEndTime}
              type="time"
              isRequired
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NativeSelect
              label={S.unavailability.reason}
              value={reason}
              onChange={(e) => setReason(e.target.value as UnavailabilityReason)}
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {unavailabilityReasonLabel(r)}
                </option>
              ))}
            </NativeSelect>
            <Field label={S.unavailability.note} value={note} onChange={setNote} />
          </div>
          {coveredRead.loadError ? (
            <Alert tone="warn" role="status">
              {coveredRead.loadError}
            </Alert>
          ) : null}
          {covered.length > 0 ? (
            <Alert tone="warn" role="status">
              <p className="font-medium">{S.unavailability.covers(covered.length)}</p>
              <ul className="mt-1 list-disc pl-4">
                {covered.map((c) => (
                  <li key={c.key}>
                    <span className="tabular-nums">
                      {formatDayMedium(c.at.slice(0, 10))} {c.at.slice(11, 16)}
                    </span>{' '}
                    — {c.who} ({c.what})
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-sm">{S.unavailability.coversHint}</p>
            </Alert>
          ) : null}
          {error ? (
            <Alert tone="error" role="alert">
              {error}
            </Alert>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" isDisabled={busy}>
              {busy ? S.common.loading : S.unavailability.add}
            </Button>
            <Button type="button" variant="secondary" onPress={onClose}>
              {S.common.close}
            </Button>
          </div>
        </form>
      </div>
    </ModalShell>
  )
}

/** "mercredi 16 juillet 2026 · 09:00–12:00", or both days spelled out when the window spans days. */
function windowLabel(w: PractitionerUnavailability): string {
  const startDay = w.start.slice(0, 10)
  const endDay = w.end.slice(0, 10)
  if (startDay === endDay) {
    return `${formatDayLong(startDay)} · ${formatTime(w.start)}–${formatTime(w.end)}`
  }
  return `${formatDayLong(startDay)} ${formatTime(w.start)} → ${formatDayLong(endDay)} ${formatTime(w.end)}`
}
