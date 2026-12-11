import { SegmentedControl } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { mobileMoneyOperatorOptions } from './billingLabels'

/** Which mobile money operator the money came through: one press, from the till's short list. */
export function OperatorChoice({
  operator,
  onChange,
}: {
  operator: string
  onChange: (operator: string) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium text-ink">{S.billing.operator}</span>
      <SegmentedControl
        aria-label={S.billing.operator}
        size="md"
        options={mobileMoneyOperatorOptions()}
        selected={operator}
        onSelect={onChange}
      />
    </div>
  )
}
