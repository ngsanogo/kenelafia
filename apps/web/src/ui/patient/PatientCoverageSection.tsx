import { Card, DateField, Field, NumberInput, SelectField } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { toMajorUnits, toMinorUnits } from '@kenelafia/api-contract'
import type { CoverageType } from '@kenelafia/domain/entities'
import { isInsuranceCoverage, type CoverageInput } from '@kenelafia/domain/coverage'
import { COVERAGE_OPTIONS } from './patientFormOptions'
import { AmountInput, useCurrency } from '@/ui/common/money'

function CoverageCheckbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (b: boolean) => void
  label: string
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-ink">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 size-4 shrink-0 accent-ink"
      />
      {label}
    </label>
  )
}

/** A canonical number already stored on the form, or no number. */
function committedNumber(text: string | undefined): number {
  const trimmed = text?.trim() ?? ''
  if (trimmed === '') return Number.NaN
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : Number.NaN
}

/** Coverage editor: insurer fields only for insurance types; rate is declarative, not billed. */
export function PatientCoverageSection({
  value,
  onChange,
}: {
  value: CoverageInput
  onChange: (patch: Partial<CoverageInput>) => void
}) {
  const currency = useCurrency()
  const insurance = isInsuranceCoverage(value.type)
  const ceilingMajor = committedNumber(value.ceiling)
  return (
    <Card title={S.coverage.title} bodyClassName="flex flex-col gap-4">
      <SelectField
        label={S.coverage.type}
        options={COVERAGE_OPTIONS}
        selectedKey={value.type}
        onChange={(k) => onChange({ type: k as CoverageType })}
      />
      {insurance ? (
        <>
          <Field
            label={S.coverage.payer}
            description={S.coverage.payerHint}
            value={value.payer ?? ''}
            onChange={(v) => onChange({ payer: v })}
            autoComplete="off"
          />
          <Field
            label={S.coverage.memberId}
            value={value.memberId ?? ''}
            onChange={(v) => onChange({ memberId: v })}
            autoComplete="off"
          />
          <Field
            label={S.coverage.category}
            value={value.category ?? ''}
            onChange={(v) => onChange({ category: v })}
            autoComplete="off"
          />
          <NumberInput
            label={S.coverage.rate}
            description={S.coverage.rateHint}
            value={committedNumber(value.ratePercent)}
            onChange={(n) => onChange({ ratePercent: Number.isFinite(n) ? String(n) : '' })}
            minValue={0}
            maxValue={100}
            decimals={2}
          />
          <AmountInput
            label={S.coverage.ceiling}
            value={Number.isFinite(ceilingMajor) ? toMinorUnits(ceilingMajor, currency) : Number.NaN}
            onChange={(minor) =>
              onChange({
                ceiling: Number.isFinite(minor) ? String(toMajorUnits(minor, currency)) : '',
              })
            }
          />
          <div className="grid grid-cols-2 gap-2">
            <DateField
              label={S.coverage.validFrom}
              value={value.validFrom ?? ''}
              onChange={(v) => onChange({ validFrom: v })}
            />
            <DateField
              label={S.coverage.validTo}
              value={value.validTo ?? ''}
              onChange={(v) => onChange({ validTo: v })}
            />
          </div>
          <CoverageCheckbox
            checked={!!value.directBilling}
            onChange={(b) => onChange({ directBilling: b })}
            label={S.coverage.directBilling}
          />
          <CoverageCheckbox
            checked={!!value.verified}
            onChange={(b) => onChange({ verified: b })}
            label={S.coverage.verified}
          />
        </>
      ) : null}
      {value.type === 'program' ? <p className="text-sm text-muted">{S.coverage.programNote}</p> : null}
      {value.type !== 'self-pay' ? (
        <Field
          label={S.coverage.notes}
          value={value.notes ?? ''}
          onChange={(v) => onChange({ notes: v })}
        />
      ) : null}
    </Card>
  )
}
