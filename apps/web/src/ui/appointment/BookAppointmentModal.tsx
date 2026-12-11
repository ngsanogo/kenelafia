import { useEffect, useRef, useState } from 'react'
import { CalendarPlus } from 'lucide-react'
import { Dialog, Modal, ModalOverlay } from 'react-aria-components'
import { Alert, Button, Card, Field, IconButton, NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { todayLocalIso } from '@/core/clock'
import type { ProgramDef } from '@kenelafia/domain/programs'
import type { User, VisitMotive } from '@kenelafia/domain/entities'
import type { OfferedSlot } from '@kenelafia/api-contract'
import { userFacingError } from '@/ui/common/errorMessage'
import { APPOINTMENT_DURATION_CHOICES } from '@kenelafia/domain/appointmentSlot'
import { DEFAULT_APPOINTMENT_MINUTES } from '@kenelafia/api-contract'
import {
  APPOINTMENT_TYPES,
  DEFAULT_APPOINTMENT_TYPE_ID,
  appointmentTypeDefaultMinutes,
} from '@kenelafia/domain/appointmentType'
import { appointmentTypeLabel } from './appointmentLabels'
import { motiveProgramId } from '@/repo/visitMotives'
import {
  MAX_RECURRENCE_COUNT,
  type RecurrenceFrequency,
  type RecurrenceRule,
} from '@kenelafia/domain/appointmentRecurrence'
import { roleLabel } from '@/auth/roleLabel'
import { X } from 'lucide-react'

/** An existing appointment overlapping the target slot, ready to display. */
export interface SlotConflictView {
  /** Wall-clock time "HH:mm" of the conflicting appointment. */
  time: string
  /** Who/what occupies the slot (patient name, program…). */
  label: string
}

/** Everything the booking form collects — a single object so recurrence rides along cleanly. */
export interface BookAppointmentDraft {
  date: string
  time: string
  /**
   * The clinical programme the visit opens: the one the form was opened for, else the motive's
   * (`motiveProgramId`) — the desk books a motive, never a programme.
   */
  programId: string
  /** The desk's free-text note ("Note"), distinct from the motive. */
  reason?: string
  practitionerId: string
  durationMinutes: number
  /** Visit nature (catalog id) — the picked type; drives the default duration. */
  appointmentType: string
  /** The facility motive picked, when the facility has motives. */
  motiveId?: string
  resourceId?: string
  /** Present when "repeat" is on: the whole series is booked at once. */
  recurrence?: RecurrenceRule
}

/**
 * Reusable appointment booking modal — SSOT UI.
 *
 * Presentation only: no database access. The parent supplies `onFindConflicts`, which returns a list
 * READY TO DISPLAY — so the modal does not resolve patient names itself.
 */
export function BookAppointmentModal({
  program,
  practitioners,
  defaultPractitionerId,
  defaultDate,
  defaultTime,
  defaultAppointmentType,
  defaultMotiveId,
  onClose,
  onSubmit,
  onFindConflicts,
  motives = [],
  onFindNextFree,
}: {
  /**
   * The programme a clinician chose to book under. Absent when booking by motive: the motive then
   * decides the programme.
   */
  program?: ProgramDef
  /** Who patients may be booked with (`listBookablePractitioners`). */
  practitioners: readonly User[]
  /** `''` when the person booking must choose (`defaultPractitionerId` in `auth/practitioners`). */
  defaultPractitionerId: string
  /** Pre-fills the date/time — e.g. the slot clicked in the agenda grid. */
  defaultDate?: string
  defaultTime?: string
  /** Pre-fills the visit type — e.g. a waiting-list entry that named one. */
  defaultAppointmentType?: string
  /** Pre-fills the motive — e.g. a waiting-list entry that named one. */
  defaultMotiveId?: string
  onClose: () => void
  onSubmit: (draft: BookAppointmentDraft) => Promise<void>
  /** Finds practitioner AND resource appointments overlapping the slot. Omitted = no warning. */
  onFindConflicts?: (
    date: string,
    time: string,
    practitionerId: string,
    durationMinutes: number,
    resourceId: string | undefined,
  ) => Promise<SlotConflictView[]>
  /**
   * The facility's active motives. With at least one, the form books a motive — its
   * duration pre-filled — instead of a fixed visit type.
   */
  motives?: readonly VisitMotive[]
  /** The next free time for a motive with a clinician; the form offers it when given. */
  onFindNextFree?: (motive: VisitMotive, practitionerId: string) => Promise<OfferedSlot | null>
}) {
  const initialType = defaultAppointmentType ?? DEFAULT_APPOINTMENT_TYPE_ID
  const [date, setDate] = useState(defaultDate ?? todayLocalIso())
  const [time, setTime] = useState(defaultTime ?? '09:00')
  const [appointmentType, setAppointmentType] = useState(initialType)
  const [durationMinutes, setDurationMinutes] = useState<number>(
    appointmentTypeDefaultMinutes(initialType) ?? DEFAULT_APPOINTMENT_MINUTES,
  )
  const [reason, setReason] = useState('')
  const [resourceId, setResourceId] = useState('')
  const [practitionerId, setPractitionerId] = useState(defaultPractitionerId)
  const [repeat, setRepeat] = useState(false)
  const [frequency, setFrequency] = useState<RecurrenceFrequency>('weekly')
  const [count, setCount] = useState(4)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [motiveId, setMotiveId] = useState<string>(defaultMotiveId ?? '')
  const [nextFreeNote, setNextFreeNote] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<SlotConflictView[]>([])
  /**
   * Conflict lookup failed. Booking stays allowed (warn-never-block), but silently clearing
   * conflicts would look like a free slot — fail-open on the one check that exists to prevent
   * double-booking. Surface the failure so the clinician knows the warning is unavailable.
   */
  const [conflictCheckFailed, setConflictCheckFailed] = useState(false)
  // The picker shows whenever there is a choice to make, or a choice still to be made.
  const showPractitionerPicker = practitioners.length > 1 || practitionerId === ''
  // The motives this clinician takes: a motive kept to some clinicians is offered to them only.
  const bookable = motives.filter(
    (m) => !m.practitionerIds?.length || m.practitionerIds.includes(practitionerId),
  )
  const motive = bookable.find((m) => m.id === motiveId) ?? bookable[0]
  // A motive fixes the duration; the duration list always holds it, even off the usual choices.
  const durationChoices = [...new Set<number>([...APPOINTMENT_DURATION_CHOICES, durationMinutes])].sort(
    (a, b) => a - b,
  )

  // The motive shown sets the duration each time it changes — the first one the clinician takes, a
  // waiting patient's, one picked — and a duration typed afterwards stands until the motive changes.
  const durationOf = useRef<string | null>(null)
  useEffect(() => {
    if (motive && durationOf.current !== motive.id) {
      durationOf.current = motive.id
      setDurationMinutes(motive.durationMinutes)
    }
  }, [motive])

  async function fillNextFree() {
    if (!motive || !onFindNextFree) return
    setNextFreeNote(null)
    const slot = await onFindNextFree(motive, practitionerId)
    if (!slot) {
      setNextFreeNote(S.appointment.nextFreeNone)
      return
    }
    setDate(slot.start.slice(0, 10))
    setTime(slot.start.slice(11, 16))
  }

  // Conflict search on each slot change. `stale` prevents a slow response
  // from an abandoned slot overwriting the current slot warning.
  useEffect(() => {
    if (!onFindConflicts || !date || !time || !practitionerId) {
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
                  <CalendarPlus size={20} aria-hidden />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-ink">{S.appointment.new}</h3>
                  <p className="text-sm text-muted">{program?.frLabel ?? motive?.label}</p>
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
                if (!practitionerId) {
                  setError(S.appointment.practitionerRequired)
                  return
                }
                setBusy(true)
                setError(null)
                const safeCount = Math.min(Math.max(Math.round(count), 1), MAX_RECURRENCE_COUNT)
                void onSubmit({
                  date,
                  time,
                  programId: program?.id ?? motiveProgramId(motive),
                  reason: reason.trim() || undefined,
                  practitionerId,
                  durationMinutes,
                  appointmentType: motive?.legacyTypeId ?? appointmentType,
                  ...(motive ? { motiveId: motive.id } : {}),
                  resourceId: resourceId.trim() || undefined,
                  recurrence: repeat ? { frequency, interval: 1, count: safeCount } : undefined,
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
              {motive && onFindNextFree && practitionerId ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button type="button" variant="secondary" onPress={() => void fillNextFree()}>
                    {S.appointment.nextFree}
                  </Button>
                  {nextFreeNote ? (
                    <p role="status" className="text-sm text-muted">
                      {nextFreeNote}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-3">
                {motive ? (
                  <NativeSelect
                    label={S.appointment.motive}
                    value={motive.id}
                    onChange={(e) => {
                      const next = bookable.find((m) => m.id === e.target.value)
                      if (!next) return
                      setMotiveId(next.id)
                      setDurationMinutes(next.durationMinutes)
                    }}
                  >
                    {bookable.map((m) => (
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
                      // Picking a type pre-fills its default duration; the operator can still override
                      // it below. Only when the default is known (a catalog id) — an unknown id leaves
                      // the current duration untouched.
                      const mins = appointmentTypeDefaultMinutes(next)
                      if (mins != null) setDurationMinutes(mins)
                    }}
                  >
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
                  {durationChoices.map((m) => (
                    <option key={m} value={m}>
                      {S.appointment.durationMinutes(m)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              {practitioners.length === 0 ? (
                <Alert tone="warn" role="status">
                  {S.appointment.noPractitioner}
                </Alert>
              ) : showPractitionerPicker ? (
                <NativeSelect
                  label={S.appointment.practitioner}
                  value={practitionerId}
                  onChange={(e) => setPractitionerId(e.target.value)}
                  isRequired
                >
                  {practitionerId === '' ? (
                    <option value="" disabled>
                      {S.appointment.practitionerChoose}
                    </option>
                  ) : null}
                  {practitioners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({roleLabel(p.role)})
                    </option>
                  ))}
                </NativeSelect>
              ) : null}
              <Field
                label={S.appointment.reason}
                value={reason}
                onChange={setReason}
                placeholder={S.appointment.reasonPlaceholder}
              />
              <Field
                label={S.appointment.room}
                value={resourceId}
                onChange={setResourceId}
                placeholder={S.appointment.roomPlaceholder}
              />
              <div className="flex flex-col gap-3 rounded-md border border-line bg-fill p-3">
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={repeat}
                    onChange={(e) => setRepeat(e.target.checked)}
                    className="h-4 w-4 accent-ink"
                  />
                  {S.appointment.repeat}
                </label>
                {repeat ? (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <NativeSelect
                        label={S.appointment.recurrenceFrequency}
                        value={frequency}
                        onChange={(e) => setFrequency(e.target.value as RecurrenceFrequency)}
                      >
                        <option value="daily">{S.appointment.frequencyDaily}</option>
                        <option value="weekly">{S.appointment.frequencyWeekly}</option>
                        <option value="monthly">{S.appointment.frequencyMonthly}</option>
                      </NativeSelect>
                      <Field
                        label={S.appointment.recurrenceCount}
                        value={String(count)}
                        onChange={(v) => setCount(Number(v) || 1)}
                        inputMode="numeric"
                        max={String(MAX_RECURRENCE_COUNT)}
                      />
                    </div>
                    <p className="text-sm text-muted">
                      {S.appointment.recurrenceSummary(
                        Math.min(Math.max(Math.round(count), 1), MAX_RECURRENCE_COUNT),
                      )}
                    </p>
                  </>
                ) : null}
              </div>
              {conflictCheckFailed ? (
                <Alert tone="warn" role="status">
                  {S.appointment.conflictCheckFailed}
                </Alert>
              ) : null}
              {conflicts.length > 0 ? (
                // A warning, never a block: over-booking is legitimate practice. We inform; the
                // clinician decides (same rule as patient deduplication).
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
                <Button type="submit" isDisabled={busy || practitioners.length === 0} className="flex-1">
                  {busy ? S.common.loading : S.appointment.book}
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
