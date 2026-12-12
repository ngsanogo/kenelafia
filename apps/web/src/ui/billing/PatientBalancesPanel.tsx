import { useCallback } from 'react'
import { Card } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import { facilityOutstandingTotalXof, type PatientOutstandingBalance } from '@kenelafia/domain/billing'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { resolveMerged } from '@/repo/patients'
import { listPatientOutstandingBalances } from '@/repo/cashQueue'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadable } from '@/ui/common/useLoadable'
import { useMoney } from '@/ui/common/money'

/**
 * Outstanding balances by patient — the receivables register on the billing home.
 * Distinct from the cash queue: no unbilled dispenses, no quick-pay chrome; one row per debtor
 * with the facility total in the header so a manager can follow who still owes what.
 */
export function PatientBalancesPanel({
  rt,
  onOpenInvoice,
}: {
  rt: AppRuntime
  onOpenInvoice: (invoiceId: string) => void
}) {
  const money = useMoney()
  const load = useCallback(async () => {
    const rows = await listPatientOutstandingBalances(rt.db, rt.repos)
    const names = new Map<string, string>()
    for (const row of rows) {
      const p = await resolveMerged(rt.repos, row.patientId)
      names.set(row.patientId, p ? formatPatientName(p) : row.patientId.slice(0, 8))
    }
    return { rows, names }
  }, [rt])
  const { data, loadError } = useLoadable(load, {
    fallbackMessage: S.billing.balancesLoadError,
  })

  if (loadError) {
    return (
      <Card title={S.billing.balancesTitle}>
        <p className="text-sm text-alert" role="alert">
          {loadError}
        </p>
      </Card>
    )
  }

  if (data == null) {
    return (
      <Card title={S.billing.balancesTitle}>
        <ListSkeleton rows={3} />
      </Card>
    )
  }

  const { rows, names } = data
  if (rows.length === 0) return null

  const totalXof = facilityOutstandingTotalXof(rows)

  return (
    <Card
      title={S.billing.balancesTitle}
      description={S.billing.balancesHint}
      action={
        <p className="text-sm font-semibold text-alert tabular-nums">
          {fmt(S.billing.balancesSummary, {
            patients: rows.length,
            total: money(totalXof),
          })}
        </p>
      }
    >
      <ul className="flex flex-col gap-4">
        {rows.map((row) => (
          <PatientBalanceRow
            key={row.patientId}
            row={row}
            name={names.get(row.patientId) ?? row.patientId.slice(0, 8)}
            onOpenInvoice={onOpenInvoice}
          />
        ))}
      </ul>
    </Card>
  )
}

function PatientBalanceRow({
  row,
  name,
  onOpenInvoice,
}: {
  row: PatientOutstandingBalance
  name: string
  onOpenInvoice: (invoiceId: string) => void
}) {
  const money = useMoney()
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h3 className="text-base font-semibold break-words text-ink">{name}</h3>
        <p className="text-sm font-semibold text-alert tabular-nums">{money(row.balanceXof)}</p>
      </div>
      <p className="text-sm text-muted">
        {fmt(S.billing.balancesInvoiceCount, { n: row.invoiceCount })}
        {' · '}
        {fmt(S.billing.balancesOldest, { date: formatRecordedDay(row.oldestIssuedAt) })}
      </p>
      <ul className="flex flex-col">
        {row.invoices.map((inv) => (
          <li key={inv.invoiceId}>
            <button
              type="button"
              onClick={() => onOpenInvoice(inv.invoiceId)}
              className="flex w-full flex-wrap items-baseline justify-between gap-x-4 rounded-md px-2 py-1 text-left text-sm transition-colors hover:bg-fill"
            >
              <span className="break-words text-ink">
                {fmt(S.billing.invoiceNo, { no: inv.readableId })}
                <span className="ml-2 whitespace-nowrap text-muted">
                  {formatRecordedDay(inv.issuedAt)}
                </span>
              </span>
              <span className="tabular-nums text-ink">{money(inv.balanceXof)}</span>
            </button>
          </li>
        ))}
      </ul>
    </li>
  )
}
