import { Card, Field, SelectField } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { CoverageType } from '@kenelafia/domain/entities'
import { isInsuranceCoverage, type CoverageInput } from '@kenelafia/domain/coverage'
import { COVERAGE_OPTIONS } from './patientFormOptions'
import { useAmountLabel } from '@/ui/common/money'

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

/** Coverage editor: insurer fields only for insurance types; rate is declarative, not billed. */
export function PatientCoverageSection({
  value,
  onChange,
}: {
  value: CoverageInput
  onChange: (patch: Partial<CoverageInput>) => void
}) {
  const amountLabel = useAmountLabel()
  const insurance = isInsuranceCoverage(value.type)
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
          <Field
            label={S.coverage.rate}
            description={S.coverage.rateHint}
            value={value.ratePercent ?? ''}
            onChange={(v) => onChange({ ratePercent: v })}
            inputMode="numeric"
            autoComplete="off"
          />
          <Field
            label={amountLabel(S.coverage.ceiling)}
            value={value.ceiling ?? ''}
            onChange={(v) => onChange({ ceiling: v })}
            inputMode="decimal"
            autoComplete="off"
          />
          <div className="grid grid-cols-2 gap-2">
            <Field
              label={S.coverage.validFrom}
              value={value.validFrom ?? ''}
              onChange={(v) => onChange({ validFrom: v })}
              type="date"
            />
            <Field
              label={S.coverage.validTo}
              value={value.validTo ?? ''}
              onChange={(v) => onChange({ validTo: v })}
              type="date"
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
