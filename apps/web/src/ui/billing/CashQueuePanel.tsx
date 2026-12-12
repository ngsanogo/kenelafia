import { useCallback, useState } from 'react'
import { useLoadable } from '../common/useLoadable'
import { Pill, Receipt, Wallet } from 'lucide-react'
import { Button, Card, EmptyState } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { resolveMerged } from '@/repo/patients'
import { billDispenseMovements } from '@/repo/prescriptionDispensing'
import { buildCashQueue, type CashQueuePatientRow } from '@/repo/cashQueue'
import { QuickCashPayButton } from './QuickCashPayButton'
import { BillingReceiptOverlay } from './BillingReceiptOverlay'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useMoney } from '@/ui/common/money'

/**
 * Multi-patient cash desk queue: unbilled dispensations + outstanding invoices grouped
 * by patient. Each patient card bills its own dispenses in one action (no cross-patient selection).
 *
 * Loading ≠ empty ≠ error: while IndexedDB hydrates we show a skeleton (never a blank hole);
 * a failed read shows an alert, never "nothing to collect"; a queue that is genuinely empty says
 * that nobody is waiting to pay, so the till never wonders whether the queue is missing.
 */
export function CashQueuePanel({
  rt,
  session,
  site,
  onOpenInvoice,
}: {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  onOpenInvoice: (invoiceId: string) => void
}) {
  const money = useMoney()
  const [busyPatient, setBusyPatient] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [receiptInvoiceId, setReceiptInvoiceId] = useState<string | null>(null)
  const canBill = sessionCan(session, 'billing:manage')

  const load = useCallback(async () => {
    const queue = await buildCashQueue(rt.db, rt.repos, {
      dispensing: sessionCan(session, 'pharmacy:write'),
    })
    const names = new Map<string, string>()
    // The organisation the patient's coverage names today, offered for a third-party settlement
    // when the invoice froze none.
    const coveragePayers = new Map<string, string>()
    for (const pid of queue.map((r) => r.patientId)) {
      const p = await resolveMerged(rt.repos, pid)
      names.set(pid, p ? formatPatientName(p) : pid.slice(0, 8))
      const payer = p?.coverage?.payer?.trim()
      if (payer) coveragePayers.set(pid, payer)
    }
    return { rows: queue, names, coveragePayers }
  }, [rt, session])
  // Through the shared hook: its stale-response guard matters here — a slow read settling after a
  // newer one (a bill, a quick payment) must not repaint the queue as it was before the money moved.
  const { data, loadError, reload } = useLoadable(load, {
    fallbackMessage: S.billing.cashQueueLoadError,
  })

  async function billPatientDispenses(row: CashQueuePatientRow) {
    if (row.unbilledLines.length === 0) return
    setBusyPatient(row.patientId)
    setError(null)
    try {
      const invoice = await billDispenseMovements(
        rt.db,
        rt.repos,
        {
          patientId: row.patientId,
          movementIds: row.unbilledLines.map((l) => l.movementId),
        },
        session.ctx,
      )
      await reload()
      onOpenInvoice(invoice.id)
    } catch {
      setError(S.billing.unbilledBillError)
    } finally {
      setBusyPatient(null)
    }
  }

  if (loadError) {
    return (
      <Card title={S.billing.cashQueueTitle}>
        <p className="text-sm text-alert" role="alert">
          {loadError}
        </p>
      </Card>
    )
  }

  if (data == null) {
    return (
      <Card title={S.billing.cashQueueTitle}>
        <ListSkeleton rows={3} />
      </Card>
    )
  }

  // The receipt of the payment just taken outlives the queue row it came from: paying the last
  // patient empties the queue, and the receipt must still show.
  const receipt = receiptInvoiceId ? (
    <BillingReceiptOverlay
      rt={rt}
      site={site}
      invoiceId={receiptInvoiceId}
      onClose={() => setReceiptInvoiceId(null)}
    />
  ) : null

  const { rows, names, coveragePayers } = data
  if (rows.length === 0) {
    return (
      <Card title={S.billing.cashQueueTitle}>
        <EmptyState
          icon={<Wallet size={22} aria-hidden />}
          title={S.billing.cashQueueEmpty}
          description={S.billing.cashQueueEmptyHint}
        />
        {receipt}
      </Card>
    )
  }

  return (
    <Card
      title={S.billing.cashQueueTitle}
      description={S.billing.cashQueueHint}
      action={
        <p className="text-sm text-muted tabular-nums">
          {fmt(S.billing.cashQueuePatients, { n: rows.length })}
        </p>
      }
    >
      {error ? (
        <p className="mb-2 text-sm text-alert" role="alert">
          {error}
        </p>
      ) : null}

      {/* A rule between two people: the queue is long, and each block is one person's bill. */}
      <ul className="flex flex-col divide-y divide-line">
        {rows.map((row) => {
          const balanceDue = row.outstanding.reduce((sum, i) => sum + i.balanceXof, 0)
          const busy = busyPatient === row.patientId
          const name = names.get(row.patientId) ?? row.patientId.slice(0, 8)
          return (
            <li key={row.patientId} className="flex flex-col gap-2 py-4 first:pt-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 className="text-base font-semibold break-words text-ink">{name}</h3>
                {balanceDue > 0 ? (
                  <p className="text-sm text-alert tabular-nums">
                    {S.billing.cashQueueBalanceDue} {money(balanceDue)}
                  </p>
                ) : null}
              </div>

              {row.unbilledLines.length > 0 ? (
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1 text-sm text-muted">
                      <Pill size={16} aria-hidden />
                      {S.billing.unbilledTitle}
                    </p>
                    <ul className="mt-1 flex flex-col gap-1">
                      {row.unbilledLines.map((line) => (
                        <li key={line.movementId} className="text-sm break-words text-ink">
                          {line.label}
                          <span className="ml-2 text-muted tabular-nums">
                            {formatRecordedDay(line.at)} · {S.billing.unbilledQty} {line.quantity}
                            {line.prescriptionCancelled
                              ? ` · ${S.billing.unbilledPrescriptionCancelled}`
                              : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {canBill ? (
                    <Button isPending={busy} onPress={() => void billPatientDispenses(row)}>
                      <Receipt size={16} aria-hidden />
                      {busy
                        ? S.billing.issuing
                        : fmt(S.billing.cashQueueBillDispenses, { n: row.unbilledLines.length })}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {row.outstanding.length > 0 ? (
                <ul className="flex flex-col">
                  {row.outstanding.map((inv) => (
                    <li key={inv.invoiceId} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                      {/* The invoice number keeps a column of its own, wrapping to its own line
                          before it is squeezed to one character per line beside the pay actions. */}
                      <button
                        type="button"
                        onClick={() => onOpenInvoice(inv.invoiceId)}
                        className="min-w-0 flex-1 basis-56 text-left text-sm break-words text-ink underline-offset-2 hover:underline"
                      >
                        {fmt(S.billing.invoiceNo, { no: inv.readableId })}
                        <span className="ml-2 whitespace-nowrap text-muted">
                          {formatRecordedDay(inv.issuedAt)}
                        </span>
                      </button>
                      <span className="w-28 shrink-0 text-right text-sm font-semibold tabular-nums text-ink">
                        {money(inv.balanceXof)}
                      </span>
                      <QuickCashPayButton
                        rt={rt}
                        session={session}
                        invoiceId={inv.invoiceId}
                        invoiceNo={inv.readableId}
                        payer={name}
                        insurerHint={inv.coveragePayer ?? coveragePayers.get(row.patientId)}
                        balanceXof={inv.balanceXof}
                        onPaid={(id) => {
                          void reload()
                          setReceiptInvoiceId(id)
                        }}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ul>

      {receipt}
    </Card>
  )
}
