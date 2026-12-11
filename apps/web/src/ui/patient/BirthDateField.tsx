import { useId } from 'react'
import { AlertTriangle } from 'lucide-react'
import { FIELD_DATE_CLASS, NumberInput, SelectField } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { todayLocalIso } from '@/core/clock'
import type { BirthDatePrecision } from '@kenelafia/domain/entities'
import {
  canonicalizeBirthDate,
  isPlausibleAge,
  isPlausibleYear,
  type CanonicalBirthDate,
} from '@kenelafia/domain/birthDate'

/** Birth date at variable precision — exact DOB is often unknown here. */
export interface BirthDateDraft {
  precision: BirthDatePrecision
  date: string
  year: string
  month: string
  age: string
}

export const emptyBirthDate = (): BirthDateDraft => ({
  precision: 'day',
  date: '',
  year: '',
  month: '',
  age: '',
})

const PRECISION_OPTIONS = [
  { key: 'day', label: S.patient.precisionDay },
  { key: 'month', label: S.patient.precisionMonth },
  { key: 'year', label: S.patient.precisionYear },
  { key: 'estimated-age', label: S.patient.precisionAge },
]

const MONTHS = S.patient.months.map((label, i) => ({ key: String(i + 1), label }))

export function birthDateFromDraft(
  d: BirthDateDraft,
  today: Date = new Date(),
): { ok: true; value: CanonicalBirthDate } | { ok: false; error: string } {
  if (d.precision === 'day') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return { ok: false, error: S.validation.birthDateRequired }
    const t = Date.parse(`${d.date}T00:00:00Z`)
    if (Number.isNaN(t) || t > today.getTime())
      return { ok: false, error: S.validation.birthDateInvalid }
    return { ok: true, value: canonicalizeBirthDate({ precision: 'day', date: d.date }, today) }
  }
  if (d.precision === 'month') {
    const year = Number(d.year)
    const month = Number(d.month)
    if (!isPlausibleYear(year, today) || !(month >= 1 && month <= 12))
      return { ok: false, error: S.validation.birthDateInvalid }
    return { ok: true, value: canonicalizeBirthDate({ precision: 'month', year, month }, today) }
  }
  if (d.precision === 'year') {
    const year = Number(d.year)
    if (!isPlausibleYear(year, today)) return { ok: false, error: S.validation.birthDateInvalid }
    return { ok: true, value: canonicalizeBirthDate({ precision: 'year', year }, today) }
  }
  const age = Number(d.age)
  if (!isPlausibleAge(age)) return { ok: false, error: S.validation.ageInvalid }
  return { ok: true, value: canonicalizeBirthDate({ precision: 'estimated-age', age }, today) }
}

export function BirthDateField({
  value,
  onChange,
  errorMessage,
}: {
  value: BirthDateDraft
  onChange: (next: BirthDateDraft) => void
  errorMessage?: string
}) {
  const set = (patch: Partial<BirthDateDraft>) => onChange({ ...value, ...patch })
  const dateId = useId()
  const dateErrorId = useId()

  return (
    <div className="flex flex-col gap-4">
      <SelectField
        label={S.patient.birthDate}
        options={PRECISION_OPTIONS}
        selectedKey={value.precision}
        onChange={(k) => set({ precision: k as BirthDatePrecision })}
      />
      {value.precision === 'day' && (
        <div className="flex flex-col gap-2">
          <label htmlFor={dateId} className="text-sm font-medium text-ink">
            {S.patient.precisionDay}
          </label>
          <input
            id={dateId}
            type="date"
            value={value.date}
            max={todayLocalIso()}
            onChange={(e) => set({ date: e.target.value })}
            aria-invalid={errorMessage ? true : undefined}
            aria-describedby={errorMessage ? dateErrorId : undefined}
            className={`${FIELD_DATE_CLASS} ${errorMessage ? 'border-alert' : ''}`}
          />
          {errorMessage ? (
            <p id={dateErrorId} className="flex items-start gap-1 text-sm text-alert">
              <span className="flex h-5 shrink-0 items-center">
                <AlertTriangle size={16} aria-hidden />
              </span>
              {errorMessage}
            </p>
          ) : null}
        </div>
      )}
      {value.precision === 'month' && (
        <div className="flex flex-col gap-4">
          <SelectField
            label={S.patient.precisionMonth}
            options={MONTHS}
            selectedKey={value.month}
            onChange={(k) => set({ month: k })}
          />
          <NumberInput
            label={S.patient.precisionYear}
            value={value.year ? Number(value.year) : NaN}
            onChange={(n) => set({ year: Number.isNaN(n) ? '' : String(n) })}
            formatOptions={{ useGrouping: false }}
            placeholder={S.patient.birthYearPlaceholder}
            errorMessage={errorMessage}
          />
        </div>
      )}
      {value.precision === 'year' && (
        <NumberInput
          label={S.patient.precisionYear}
          value={value.year ? Number(value.year) : NaN}
          onChange={(n) => set({ year: Number.isNaN(n) ? '' : String(n) })}
          formatOptions={{ useGrouping: false }}
          placeholder={S.patient.birthYearPlaceholder}
          errorMessage={errorMessage}
        />
      )}
      {value.precision === 'estimated-age' && (
        <NumberInput
          label={S.patient.estimatedAge}
          value={value.age ? Number(value.age) : NaN}
          onChange={(n) => set({ age: Number.isNaN(n) ? '' : String(n) })}
          formatOptions={{ useGrouping: false }}
          placeholder={S.patient.agePlaceholder}
          errorMessage={errorMessage}
        />
      )}
    </div>
  )
}
