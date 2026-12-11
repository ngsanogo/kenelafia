import { FileText, Receipt, ShieldAlert } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { Encounter } from '@kenelafia/domain/entities'
import type { ModuleNav } from '@/ui/modules/contract'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'

/** Visit title, day, GA, sensitive badge, and side actions (report / bill / mark sensitive). */
export function EncounterHeader({
  encounter,
  gaLabel,
  nav,
  canBill,
  encounterInvoiceId,
  billingBusy,
  sensitiveBusy,
  onOpenReport,
  onBillConsultation,
  onToggleSensitive,
}: {
  encounter: Encounter
  gaLabel?: string
  nav?: ModuleNav
  canBill: boolean
  encounterInvoiceId: string | null
  billingBusy: boolean
  sensitiveBusy?: boolean
  onOpenReport: () => void
  onBillConsultation: () => void
  /** Mark the visit sensitive, or clear the mark. Absent when the session cannot write clinical. */
  onToggleSensitive?: () => void
}) {
  const isSensitive = encounter.sensitive === true
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-lg font-semibold break-words text-ink">{encounter.type.text}</h2>
          {isSensitive ? (
            <span className="inline-flex items-center gap-1 self-center text-sm font-semibold text-warn">
              <ShieldAlert size={16} aria-hidden /> {S.encounter.sensitiveBadge}
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-sm text-muted tabular-nums">
          {formatRecordedDay(encounter.periodStart)}
          {gaLabel ? ` · ${S.encounter.ga} ${gaLabel}` : ''}
        </p>
        {isSensitive ? (
          <p className="mt-1 max-w-prose text-sm text-muted">{S.encounter.markSensitiveHint}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {encounter.status === 'finished' ? (
          <Button onPress={onOpenReport}>
            <FileText size={16} aria-hidden /> {S.reports.preview}
          </Button>
        ) : null}
        {canBill && encounter.status !== 'cancelled' ? (
          encounterInvoiceId ? (
            nav ? (
              <Button
                onPress={() => nav.dispatch({ kind: 'open-invoice', invoiceId: encounterInvoiceId })}
              >
                <Receipt size={16} aria-hidden /> {S.encounter.viewInvoice}
              </Button>
            ) : null
          ) : (
            <Button onPress={onBillConsultation} isDisabled={billingBusy}>
              <Receipt size={16} aria-hidden />{' '}
              {billingBusy ? S.billing.issuing : S.encounter.billConsultation}
            </Button>
          )
        ) : null}
        {onToggleSensitive && encounter.status !== 'cancelled' ? (
          <Button variant="quiet" onPress={onToggleSensitive} isDisabled={sensitiveBusy}>
            <ShieldAlert size={16} aria-hidden />{' '}
            {isSensitive ? S.encounter.unmarkSensitive : S.encounter.markSensitive}
          </Button>
        ) : null}
      </div>
    </header>
  )
}
