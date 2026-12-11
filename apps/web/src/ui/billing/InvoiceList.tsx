import { useCallback, useRef } from 'react'
import { BarChart3, Calculator, FileSpreadsheet, Plus, Receipt, Tags } from 'lucide-react'
import { Button, EmptyState } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Invoice, Payment } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import {
  formatXof,
  invoiceBalanceXof,
  invoiceGrossXof,
  settlementStatus,
} from '@kenelafia/domain/billing'
import { listRecentInvoices, listPaymentsForInvoices, RECENT_INVOICE_LIMIT } from '@/repo/billing'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { InvoiceStatus } from './InvoiceStatus'
import { CashQueuePanel } from './CashQueuePanel'
import { PatientBalancesPanel } from './PatientBalancesPanel'
import { CashDayClosedBanner } from './CashDayClosedBanner'
import { useLoadable } from '@/ui/common/useLoadable'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadMore } from '@/ui/common/useLoadMore'

interface Row {
  invoice: Invoice
  patientName: string
  payments: Payment[]
}

/** Recent site invoices (with balance and status), Billing module entry point. */
export function InvoiceList({
  rt,
  session,
  site,
  onOpen,
  onNew,
  onOpenTariffs,
  onOpenClosing,
  onOpenFinancial,
  onOpenBordereaux,
}: {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  onOpen: (invoiceId: string) => void
  onNew: () => void
  onOpenTariffs: () => void
  onOpenClosing: () => void
  onOpenFinancial: () => void
  onOpenBordereaux: () => void
}) {
  // Growing window: the home list is capped at `RECENT_INVOICE_LIMIT`; "Afficher plus" widens
  // it a page at a time. There is no filter here (it is always "recent, all patients"), so no reset.
  const { limit, loadMore } = useLoadMore(RECENT_INVOICE_LIMIT)
  // The window is a re-read SIGNAL, not part of the source: widening it must keep the rows already
  // on screen while the next page loads, where a new `load` identity would reset them to a skeleton
  // and drop the reader's scroll position. The ref hands the current window to the stable `load`.
  const limitRef = useRef(limit)
  limitRef.current = limit

  const load = useCallback(async () => {
    const pageSize = limitRef.current
    // Fetch ONE more than the window (bounded, never an open `.toArray()`): the extra row tells
    // us another page exists without a second count query. Only the page is hydrated/enriched.
    const fetched = await listRecentInvoices(rt.db, rt.repos, pageSize + 1)
    const invoices = fetched.slice(0, pageSize)
    const byInvoice = await listPaymentsForInvoices(
      rt.db,
      rt.repos,
      invoices.map((i) => i.id),
    )
    const patientIds = [...new Set(invoices.map((i) => i.patientId))]
    const patients = await Promise.all(patientIds.map((id) => rt.repos.patients.get(id)))
    const patientNameById = new Map(
      patientIds.map((id, i) => {
        const patient = patients[i]
        return [id, patient ? formatPatientName(patient) : id.slice(0, 8)] as const
      }),
    )
    const rows: Row[] = invoices.map((invoice) => ({
      invoice,
      patientName: patientNameById.get(invoice.patientId) ?? invoice.patientId.slice(0, 8),
      payments: byInvoice.get(invoice.id) ?? [],
    }))
    return { rows, hasMore: fetched.length > pageSize }
  }, [rt])
  // A failed read is an alert, never "no invoice yet": the two must not render together.
  const { data, loadError } = useLoadable(load, { signals: [limit], fallbackMessage: S.errors.generic })
  const rows = data?.rows ?? null
  const hasMore = data?.hasMore ?? false

  const canManage = sessionCan(session, 'billing:manage')

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-4">
        <div>
          <h1 className="text-xl font-semibold text-ink">{S.billing.title}</h1>
          <p className="mt-1 text-sm text-muted">{S.billing.subtitle}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage ? (
            <Button variant="primary" onPress={onNew}>
              <Plus size={16} aria-hidden /> {S.billing.newInvoice}
            </Button>
          ) : null}
          <Button onPress={onOpenClosing}>
            <Calculator size={16} aria-hidden /> {S.billing.closingOpen}
          </Button>
          {/* Open to anyone who may read billing: consulting the price list is not a change, and
              TariffGrid gates the edits themselves on `billing:tariffs`. */}
          <Button onPress={onOpenTariffs}>
            <Tags size={16} aria-hidden /> {S.billing.tariffGrid}
          </Button>
          <Button onPress={onOpenFinancial}>
            <BarChart3 size={16} aria-hidden /> {S.billing.financialOpen}
          </Button>
          <Button onPress={onOpenBordereaux}>
            <FileSpreadsheet size={16} aria-hidden /> {S.billing.bordereauxOpen}
          </Button>
        </div>
        {/* Shown once for the whole screen, never once per invoice in the queue. */}
        {canManage ? <CashDayClosedBanner rt={rt} /> : null}
      </header>

      <CashQueuePanel rt={rt} session={session} site={site} onOpenInvoice={onOpen} />

      <PatientBalancesPanel rt={rt} onOpenInvoice={onOpen} />

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold text-ink">{S.billing.recentInvoices}</h2>

        {loadError ? (
          <p className="text-sm text-alert" role="alert">
            {loadError}
          </p>
        ) : rows == null ? (
          <ListSkeleton rows={5} />
        ) : rows.length === 0 ? (
          <EmptyState icon={<Receipt size={22} aria-hidden />} title={S.billing.empty} />
        ) : (
          <ul className="flex flex-col">
            {rows.map(({ invoice, patientName, payments }) => {
              const isVoid = invoice.status === 'void'
              const gross = invoiceGrossXof(invoice.lines)
              const balance = invoiceBalanceXof(invoice.lines, payments)
              // Balance is only worth repeating when PART of the bill is still owed — for an unpaid
              // invoice it equals the gross already shown, so we would be printing it twice.
              const partiallyOwed = !isVoid && balance > 0 && balance < gross
              return (
                <li key={invoice.id}>
                  {/* One button per invoice: its name carries the patient, the number, the status
                      and the amount, so the row reads the same to a screen reader. */}
                  <button
                    type="button"
                    onClick={() => onOpen(invoice.id)}
                    className="flex w-full flex-wrap items-baseline gap-x-4 gap-y-1 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
                  >
                    <span className="min-w-0 flex-1 basis-56">
                      <span
                        className={`block font-semibold break-words ${isVoid ? 'text-muted line-through' : 'text-ink'}`}
                      >
                        {patientName}
                      </span>
                      <span className="block text-sm break-words text-muted">
                        {fmt(S.billing.invoiceNo, { no: invoice.readableId })} ·{' '}
                        {formatRecordedDay(invoice.issuedAt)}
                      </span>
                    </span>
                    <span className="w-28 shrink-0">
                      <InvoiceStatus
                        settlement={settlementStatus(invoice.lines, payments)}
                        isVoid={isVoid}
                      />
                    </span>
                    <span className="w-40 shrink-0 text-right">
                      <span
                        className={`block font-semibold tabular-nums ${isVoid ? 'text-muted line-through' : 'text-ink'}`}
                      >
                        {formatXof(gross)}
                      </span>
                      {partiallyOwed ? (
                        <span className="block text-sm tabular-nums text-alert">
                          {S.billing.balance} : {formatXof(balance)}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {hasMore ? (
          <div className="flex justify-center">
            <Button onPress={loadMore}>{S.common.loadMore}</Button>
          </div>
        ) : null}
      </section>
    </div>
  )
}
