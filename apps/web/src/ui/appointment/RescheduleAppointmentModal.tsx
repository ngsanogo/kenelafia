import { useEffect, useState } from 'react'
import { CalendarClock, X } from 'lucide-react'
import { Dialog, Modal, ModalOverlay } from 'react-aria-components'
import { Alert, Button, Card, Field, IconButton, NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { Appointment, User, VisitMotive } from '@kenelafia/domain/entities'
import { resolveMotive } from '@/repo/visitMotives'
import { userFacingError } from '@/ui/common/errorMessage'
import { APPOINTMENT_DURATION_CHOICES } from '@kenelafia/domain/appointmentSlot'
import {
  DEFAULT_APPOINTMENT_MINUTES,
  minutesBetween,
  normalizeLocalDateTime,
  appointmentEnd,
} from '@kenelafia/api-contract'
import { APPOINTMENT_TYPES, appointmentTypeDefaultMinutes } from '@kenelafia/domain/appointmentType'
import { appointmentTypeLabel } from './appointmentLabels'
import { roleLabel } from '@/auth/roleLabel'
import type { SlotConflictView } from './BookAppointmentModal'

/** Everything the reschedule form collects — the new slot, its resources, and the bulk-or-unit choice. */
export interface RescheduleDraft {
  date: string
  time: string
  durationMinutes: number
  appointmentType: string
  /** The facility motive, when the facility has motives. */
  motiveId?: string
  practitionerId: string
  resourceId?: string
  /** Apply to the whole series from this occurrence onward, not just this one. */
  wholeSeries: boolean
}

/**
 * Reschedule / edit an existing appointment — SSOT UI, presentation only. Pre-filled from the
 * appointment; the parent supplies `onSubmit` (which calls `rescheduleAppointment` or
 * `rescheduleAppointmentSeries`) and `onFindConflicts` (which must exclude this appointment so it
 * never clashes with its own unchanged slot).
 *
 * Same warn-never-block posture as booking: a slot/room clash is only surfaced. The hard block is a
 * declared practitioner unavailability — it comes back as an error from `onSubmit` and is shown inline.
 * For a recurring appointment a "whole series" toggle switches the write from one occurrence to the
 * rest of the series (bulk); the same time shift and field changes ride along.
 */
export function RescheduleAppointmentModal({
  appointment,
  practitioners,
  motives = [],
  onClose,
  onSubmit,
  onFindConflicts,
}: {
  appointment: Appointment
  practitioners: readonly User[]
  /**
   * The facility's motives, archived ones included (an appointment keeps the motive it was booked
   * for). With any, the form says "Motif" and offers them, as the booking form does.
   */
  motives?: readonly VisitMotive[]
  onClose: () => void
  onSubmit: (draft: RescheduleDraft) => Promise<void>
  /** Finds practitioner AND resource clashes, EXCLUDING this appointment. Omitted = no warning. */
  onFindConflicts?: (
    date: string,
    time: string,
    practitionerId: string,
    durationMinutes: number,
    resourceId: string | undefined,
  ) => Promise<SlotConflictView[]>
}) {
  const start = normalizeLocalDateTime(appointment.scheduledStart)
  const initialDuration = appointment.scheduledEnd
    ? minutesBetween(start, appointmentEnd(appointment))
    : DEFAULT_APPOINTMENT_MINUTES
  const [date, setDate] = useState(start.slice(0, 10))
  const [time, setTime] = useState(start.slice(11, 16))
  const [appointmentType, setAppointmentType] = useState(appointment.appointmentType ?? '')
  const [durationMinutes, setDurationMinutes] = useState<number>(initialDuration)
  const [motiveId, setMotiveId] = useState(() => resolveMotive(appointment, motives)?.id ?? '')
  // The active motives, and the appointment's own even if archived since.
  const motiveChoices = motives.filter((m) => m.active || m.id === motiveId)
  const [resourceId, setResourceId] = useState(appointment.resourceId ?? '')
  const [practitionerId, setPractitionerId] = useState(
    appointment.practitionerId ?? practitioners[0]?.id ?? '',
  )
  const [wholeSeries, setWholeSeries] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<SlotConflictView[]>([])
  const [conflictCheckFailed, setConflictCheckFailed] = useState(false)
  const isSeries = Boolean(appointment.seriesId?.trim())
  const showPractitionerPicker = practitioners.length > 1

  // Conflict search on each slot change (warn-never-block); `stale` guards an abandoned slot's late reply.
  useEffect(() => {
    if (!onFindConflicts || !date || !time) {
      setConflicts([])
      setConflictCheckFailed(false)
      return
    }
    let stale = false
    setConflictCheckFailed(false)
    void onFindConflicts(date, time, practitionerId, durationMinutes, resourceId.trim() || undefined)
      .then((found) => {
        if (!stale) {
          setConflicts(found)
          setConflictCheckFailed(false)
        }
      })
      .catch(() => {
        if (!stale) {
          setConflicts([])
          setConflictCheckFailed(true)
        }
      })
    return () => {
      stale = true
    }
  }, [onFindConflicts, date, time, practitionerId, durationMinutes, resourceId])

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      isDismissable
      className="fixed inset-0 z-overlay flex items-center justify-center bg-scrim p-4 backdrop-blur-sm"
    >
      <Modal className="w-full max-w-md outline-none">
        <Dialog className="outline-none">
          <Card className="shadow-overlay">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="grid h-10 w-10 place-items-center rounded-md bg-fill text-ink">
                  <CalendarClock size={20} aria-hidden />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-ink">{S.appointment.rescheduleTitle}</h3>
                  <p className="text-sm text-muted">{S.appointment.rescheduleSubtitle}</p>
                </div>
              </div>
              <IconButton label={S.common.close} onPress={onClose}>
                <X size={18} aria-hidden />
              </IconButton>
            </div>

            <form
              className="mt-5 flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault()
                setBusy(true)
                setError(null)
                void onSubmit({
                  date,
                  time,
                  durationMinutes,
                  appointmentType,
                  ...(motiveId ? { motiveId } : {}),
                  practitionerId,
                  resourceId: resourceId.trim() || undefined,
                  wholeSeries: isSeries && wholeSeries,
                })
                  .then(onClose)
                  .catch((err) => setError(userFacingError(err)))
                  .finally(() => setBusy(false))
              }}
            >
              <div className="grid grid-cols-2 gap-3">
                <Field
                  label={S.appointment.date}
                  value={date}
                  onChange={setDate}
                  type="date"
                  isRequired
                />
                <Field
                  label={S.appointment.time}
                  value={time}
                  onChange={setTime}
                  type="time"
                  isRequired
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                {motives.length > 0 ? (
                  <NativeSelect
                    label={S.appointment.motive}
                    value={motiveId}
                    onChange={(e) => {
                      const next = motives.find((m) => m.id === e.target.value)
                      if (!next) return
                      setMotiveId(next.id)
                      setDurationMinutes(next.durationMinutes)
                      if (next.legacyTypeId) setAppointmentType(next.legacyTypeId)
                    }}
                  >
                    {motiveId === '' ? (
                      <option value="" disabled>
                        {S.appointment.typeUnset}
                      </option>
                    ) : null}
                    {motiveChoices.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </NativeSelect>
                ) : (
                  <NativeSelect
                    label={S.appointment.motive}
                    value={appointmentType}
                    onChange={(e) => {
                      const next = e.target.value
                      setAppointmentType(next)
                      const mins = appointmentTypeDefaultMinutes(next)
                      if (mins != null) setDurationMinutes(mins)
                    }}
                  >
                    <option value="">{S.appointment.typeUnset}</option>
                    {APPOINTMENT_TYPES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {appointmentTypeLabel(t.id)}
                      </option>
                    ))}
                  </NativeSelect>
                )}
                <NativeSelect
                  label={S.appointment.duration}
                  value={String(durationMinutes)}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                >
                  {/* A motive's length may lie off the usual choices: the list always holds it. */}
                  {[...new Set<number>([...APPOINTMENT_DURATION_CHOICES, durationMinutes])]
                    .sort((a, b) => a - b)
                    .map((m) => (
                      <option key={m} value={m}>
                        {S.appointment.durationMinutes(m)}
                      </option>
                    ))}
                </NativeSelect>
              </div>
              {showPractitionerPicker ? (
                <NativeSelect
                  label={S.appointment.practitioner}
                  value={practitionerId}
                  onChange={(e) => setPractitionerId(e.target.value)}
                >
                  {practitioners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({roleLabel(p.role)})
                    </option>
                  ))}
                </NativeSelect>
              ) : null}
              <Field
                label={S.appointment.room}
                value={resourceId}
                onChange={setResourceId}
                placeholder={S.appointment.roomPlaceholder}
              />
              {isSeries ? (
                <div className="flex flex-col gap-2 rounded-md border border-line bg-fill p-3">
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={wholeSeries}
                      onChange={(e) => setWholeSeries(e.target.checked)}
                      className="h-4 w-4 rounded-sm border-line accent-ink"
                    />
                    {S.appointment.rescheduleSeriesOption}
                  </label>
                  {wholeSeries ? (
                    <p className="pl-6 text-xs text-muted">{S.appointment.rescheduleSeriesHint}</p>
                  ) : null}
                </div>
              ) : null}
              {conflictCheckFailed ? (
                <Alert tone="warn" role="status">
                  {S.appointment.conflictCheckFailed}
                </Alert>
              ) : null}
              {conflicts.length > 0 ? (
                <Alert tone="warn" role="status">
                  <p className="font-medium">{S.appointment.conflictTitle(conflicts.length)}</p>
                  <ul className="mt-1 list-disc pl-4">
                    {conflicts.map((c, i) => (
                      <li key={`${c.time}-${i}`}>
                        <span className="tabular-nums">{c.time}</span> — {c.label}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-sm">{S.appointment.conflictHint}</p>
                </Alert>
              ) : null}
              {error ? (
                <Alert tone="error" role="alert">
                  {error}
                </Alert>
              ) : null}
              <div className="flex gap-2 border-t border-line pt-4">
                <Button type="submit" isDisabled={busy} className="flex-1">
                  {busy ? S.common.loading : S.appointment.rescheduleConfirm}
                </Button>
                <Button type="button" variant="secondary" onPress={onClose}>
                  {S.common.cancel}
                </Button>
              </div>
            </form>
          </Card>
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}
