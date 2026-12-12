import { useId } from 'react'
import { Group, Input as RACInput, Label, TextField } from 'react-aria-components'
import {
  FIELD_CLASS,
  FIELD_GROUP_CLASS,
  FIELD_INNER_CLASS,
  FIELD_LABEL_CLASS,
} from '@/ui/common/primitives'
import { useTypedNumber } from '@/ui/common/useTypedNumber'
import { getIntlLocaleTag } from '@/i18n'
import { ErrorLine, FieldErrorLine, RequiredMark } from './fieldChrome'

/** Measure with unit beside the value; label carries the unit for screen readers only. */
export function MeasureField({
  label,
  unit,
  integer,
  value,
  onChange,
  required,
  error,
  describedBy,
}: {
  label: string
  unit?: string
  integer: boolean
  value: number
  onChange: (n: number) => void
  required?: boolean
  error?: string
  describedBy?: string
}) {
  // A count is a whole number; any other measure keeps every decimal that was typed.
  const number = useTypedNumber({ value, onChange, decimals: integer ? 0 : 20 })
  const message = number.refusal ?? error
  return (
    <TextField
      {...number.field}
      isRequired={required}
      isInvalid={message ? true : undefined}
      // Engine owns "required"; browser native message would be a second, untranslated one.
      validationBehavior="aria"
      aria-describedby={describedBy}
      className="flex flex-col gap-2"
    >
      <Label className={FIELD_LABEL_CLASS}>
        {label}
        {unit ? <span className="sr-only"> ({unit})</span> : null}
        {required ? <RequiredMark /> : null}
      </Label>
      <Group className={FIELD_GROUP_CLASS}>
        <RACInput {...number.input} className={`${FIELD_INNER_CLASS} tabular-nums`} />
        {unit ? (
          <span aria-hidden className="flex shrink-0 items-center pr-3 text-sm text-muted">
            {unit}
          </span>
        ) : null}
      </Group>
      <FieldErrorLine>{message}</FieldErrorLine>
    </TextField>
  )
}

/** A value the system computed (BMI, gestational age): read, not typed — plain text, no well. */
export function DerivedField({ label, value, unit }: { label: string; value: unknown; unit?: string }) {
  // Explicit typeof narrow on `unknown` (TS won't on the negative branch); non-finite → no value.
  const missing = value == null || value === '' || (typeof value === 'number' && !Number.isFinite(value))
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number'
        ? new Intl.NumberFormat(getIntlLocaleTag(), { maximumFractionDigits: 20 }).format(value)
        : typeof value === 'boolean' || typeof value === 'bigint'
          ? String(value)
          : value == null
            ? ''
            : (JSON.stringify(value) ?? '')
  const display = missing ? '—' : unit ? `${text} ${unit}` : text
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium text-muted">{label}</p>
      <p className="flex min-h-10 items-center text-base font-semibold break-words text-ink tabular-nums">
        {display}
      </p>
    </div>
  )
}

export function TextAreaField({
  label,
  value,
  onChange,
  required,
  error,
}: {
  label: string
  value: string
  onChange: (v: unknown) => void
  required?: boolean
  error?: string
}) {
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {label}
        {required ? <RequiredMark /> : null}
      </label>
      <textarea
        id={id}
        value={value}
        rows={5}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => onChange(e.target.value || undefined)}
        className={`${FIELD_CLASS} min-h-30 resize-y`}
      />
      {error ? <ErrorLine id={`${id}-error`}>{error}</ErrorLine> : null}
    </div>
  )
}

export function BooleanField({
  label,
  value,
  onChange,
  error,
}: {
  label: string
  value: boolean
  onChange: (v: unknown) => void
  error?: string
}) {
  return (
    <>
      <label className="flex min-h-10 cursor-pointer items-center gap-3 text-sm text-ink">
        <input
          type="checkbox"
          checked={value}
          onChange={(e) => onChange(e.target.checked)}
          className="size-5 shrink-0 accent-ink"
        />
        <span className={`min-w-0 break-words ${value ? 'font-semibold' : 'font-medium'}`}>{label}</span>
      </label>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </>
  )
}
