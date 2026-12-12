import { useCallback } from 'react'
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CirclePlus,
  CircleX,
  Receipt,
  type LucideIcon,
} from 'lucide-react'
import { Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import {
  invoiceBalanceXof,
  invoiceGrossXof,
  settlementStatus,
  type SettlementStatus,
} from '@kenelafia/domain/billing'
import { listPatientInvoices, listInvoicePayments } from '@/repo/billing'
import { settlementStatusLabel } from '@/ui/billing/billingLabels'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { LINK_CLASS, StatusMark, type StatusTone } from './registerParts'
import { useMoney } from '@/ui/common/money'

const SETTLEMENT_MARK: Record<SettlementStatus, { icon: LucideIcon; tone: StatusTone }> = {
  unpaid: { icon: CircleAlert, tone: 'alert' },
  partial: { icon: CircleDashed, tone: 'warn' },
  paid: { icon: CircleCheck, tone: 'muted' },
  overpaid: { icon: CirclePlus, tone: 'ink' },
}

/** Read-only invoice register with balances; leads with total still owed. */
export function PatientBillingPanel({
  rt,
  patientId,
  onOpenInvoice,
}: {
  rt: AppRuntime
  patientId: string
  onOpenInvoice?: (invoiceId: string) => void
}) {
  const money = useMoney()
  const loadInvoices = useCallback(async () => {
    const invoices = await listPatientInvoices(rt.db, rt.repos, patientId)
    return Promise.all(
      invoices.map(async (invoice) => {
        const payments = await listInvoicePayments(rt.db, rt.repos, invoice.id)
        return {
          invoice,
          payments,
          balance: invoiceBalanceXof(invoice.lines, payments),
        }
      }),
    )
  }, [rt, patientId])
  // Stale-response guard is in the hook (slow prior-patient read must not land here).
  const { data: rows, loadError, reload } = useLoadable(loadInvoices)

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (rows == null) return <ListSkeleton rows={3} />
  if (rows.length === 0) {
    return (
      <Card title={S.patient.billingTitle} icon={<Receipt size={16} />}>
        <p className="text-sm text-muted">{S.patient.billingEmpty}</p>
      </Card>
    )
  }

  const openBalances = rows.filter((r) => r.invoice.status !== 'void' && r.balance > 0)
  const outstandingXof = openBalances.reduce((sum, r) => sum + r.balance, 0)

  return (
    <Card
      title={S.patient.billingTitle}
      icon={<Receipt size={16} />}
      bodyClassName="flex flex-col gap-4"
    >
      {outstandingXof > 0 ? (
        <p className="flex items-center gap-2 text-base font-semibold text-alert tabular-nums">
          <CircleAlert size={18} aria-hidden className="shrink-0" />
          {fmt(S.patient.billingOutstanding, {
            amount: money(outstandingXof),
            n: openBalances.length,
          })}
        </p>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted">
          <CircleCheck size={16} aria-hidden className="shrink-0" />
          {S.patient.billingSettled}
        </p>
      )}
      <Table caption={S.patient.billingTitle} captionHidden>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.billing.bordereauxColInvoice}</th>
            <th className={TH_CLASS}>{S.common.columnDate}</th>
            <th className={`${TH_CLASS} text-right`}>{S.billing.total}</th>
            <th className={TH_CLASS}>{S.common.columnStatus}</th>
            <th className={`${TH_CLASS} text-right`}>{S.billing.balance}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ invoice, balance, payments }) => {
            const isVoid = invoice.status === 'void'
            const gross = invoiceGrossXof(invoice.lines)
            const settlement = settlementStatus(invoice.lines, payments)
            const mark = isVoid ? { icon: CircleX, tone: 'muted' as const } : SETTLEMENT_MARK[settlement]
            return (
              <tr key={invoice.id} className={TR_CLASS}>
                <td className={`${TD_CLASS} tabular-nums`}>
                  {onOpenInvoice && !isVoid ? (
                    <button
                      type="button"
                      onClick={() => onOpenInvoice(invoice.id)}
                      aria-label={`${S.encounter.viewInvoice} ${fmt(S.billing.invoiceNo, { no: invoice.readableId })}`}
                      className={LINK_CLASS}
                    >
                      {invoice.readableId}
                    </button>
                  ) : (
                    <span className={isVoid ? 'text-muted line-through' : 'text-ink'}>
                      {invoice.readableId}
                    </span>
                  )}
                </td>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                  {formatRecordedDate(invoice.issuedAt)}
                </td>
                <td
                  className={`${TD_CLASS} whitespace-nowrap text-right tabular-nums ${isVoid ? 'text-muted line-through' : 'text-ink'}`}
                >
                  {money(gross)}
                </td>
                <td className={TD_CLASS}>
                  <StatusMark icon={mark.icon} tone={mark.tone}>
                    {isVoid ? S.billing.statusVoid : settlementStatusLabel(settlement)}
                  </StatusMark>
                </td>
                <td
                  className={`${TD_CLASS} whitespace-nowrap text-right tabular-nums ${!isVoid && balance > 0 ? 'font-semibold text-ink' : 'text-muted'}`}
                >
                  {isVoid ? '' : money(balance)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </Table>
    </Card>
  )
}
