import { Ban, CircleAlert, CircleCheck, CircleDashed, CirclePlus, type LucideIcon } from 'lucide-react'
import type { BadgeTone } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { SettlementStatus } from '@kenelafia/domain/billing'
import { settlementStatusLabel, settlementStatusTone } from './billingLabels'

const ICONS: Record<SettlementStatus, LucideIcon> = {
  unpaid: CircleAlert,
  partial: CircleDashed,
  paid: CircleCheck,
  overpaid: CirclePlus,
}

const TONE_TEXT: Record<BadgeTone, string> = {
  default: 'text-muted',
  primary: 'text-ink',
  warn: 'text-warn',
  error: 'text-alert',
  success: 'text-ok',
}

/** An invoice's settlement, or its void, in a word with its icon; the tone only repeats the word. */
export function InvoiceStatus({
  settlement,
  isVoid,
}: {
  settlement: SettlementStatus
  isVoid: boolean
}) {
  const Icon = isVoid ? Ban : ICONS[settlement]
  const label = isVoid ? S.billing.statusVoid : settlementStatusLabel(settlement)
  const tone = isVoid ? TONE_TEXT.default : TONE_TEXT[settlementStatusTone(settlement)]
  return (
    <span className={`inline-flex items-center gap-1 text-sm font-medium ${tone}`}>
      <Icon size={16} className="shrink-0" aria-hidden />
      {label}
    </span>
  )
}
