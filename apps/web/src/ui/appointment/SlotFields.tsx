import { Alert, Button, DateField, Field, NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { APPOINTMENT_DURATION_CHOICES } from '@kenelafia/domain/appointmentSlot'
import type { SlotConflictCheck } from './useSlotConflicts'

/** What the window that books an appointment and the one that moves it ask in the same way. */

export function DayAndTime({
  date,
  time,
  onDate,
  onTime,
}: {
  date: string
  time: string
  onDate: (date: string) => void
  onTime: (time: string) => void
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <DateField label={S.appointment.date} value={date} onChange={onDate} isRequired />
      <Field label={S.appointment.time} value={time} onChange={onTime} type="time" isRequired />
    </div>
  )
}

/** A motive's length may lie off the usual choices: the list always holds the one in use. */
export function DurationSelect({
  value,
  onChange,
}: {
  value: number
  onChange: (minutes: number) => void
}) {
  const choices = [...new Set<number>([...APPOINTMENT_DURATION_CHOICES, value])].sort((a, b) => a - b)
  return (
    <NativeSelect
      label={S.appointment.duration}
      value={String(value)}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {choices.map((minutes) => (
        <option key={minutes} value={minutes}>
          {S.appointment.durationMinutes(minutes)}
        </option>
      ))}
    </NativeSelect>
  )
}

export function RoomField({ value, onChange }: { value: string; onChange: (room: string) => void }) {
  return (
    <Field
      label={S.appointment.room}
      value={value}
      onChange={onChange}
      placeholder={S.appointment.roomPlaceholder}
    />
  )
}

/**
 * The end of the form: what already holds the slot, why the last attempt was refused, the buttons.
 * A slot already taken is a warning, never a block: over-booking is legitimate practice, and the
 * clinician decides (same rule as patient deduplication).
 */
export function SlotFormEnd({
  check,
  error,
  busy,
  isDisabled,
  submitLabel,
  onClose,
}: {
  check: SlotConflictCheck
  error: string | null
  busy: boolean
  isDisabled?: boolean
  submitLabel: string
  onClose: () => void
}) {
  return (
    <>
      {check.failed ? (
        <Alert tone="warn" role="status">
          {S.appointment.conflictCheckFailed}
        </Alert>
      ) : null}
      {check.conflicts.length > 0 ? (
        <Alert tone="warn" role="status">
          <p className="font-medium">{S.appointment.conflictTitle(check.conflicts.length)}</p>
          <ul className="mt-1 list-disc pl-4">
            {check.conflicts.map((c, i) => (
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
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          isPending={busy}
          isDisabled={isDisabled}
          className="flex-1"
        >
          {submitLabel}
        </Button>
        <Button type="button" variant="secondary" onPress={onClose}>
          {S.common.cancel}
        </Button>
      </div>
    </>
  )
}
