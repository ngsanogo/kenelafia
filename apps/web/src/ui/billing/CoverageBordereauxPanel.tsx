import { useId, useState, type ReactNode } from 'react'
import { ArrowLeft, Download } from 'lucide-react'
import { Button, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { todayLocalIso } from '@/core/clock'
import { downloadTextFile } from '@/ui/common/download'
import { loadCoverageBordereauxSources } from '@/repo/billing'
import {
  BORDEREAU_UNASSIGNED,
  buildCoverageBordereaux,
  coverageBordereauxCsv,
  coverageBordereauxCsvFileName,
  type CoverageBordereauxReport,
  type InsurerBordereau,
} from '@/reports/coverageBordereaux'
import { ReportPeriod } from './ReportPeriod'
import { useCurrency, useMoney } from '@/ui/common/money'

/**
 * Coverage bordereaux: third-party settlements and insurance-covered claims by insurer and period,
 * with CSV export. Offline aggregates from the sealed payment and invoice journals.
 */
export function CoverageBordereauxPanel({
  rt,
  site,
  onBack,
}: {
  rt: AppRuntime
  site: SiteSingleton
  onBack: () => void
}) {
  const today = todayLocalIso()
  const monthStart = today.slice(0, 8) + '01'
  const currency = useCurrency()
  const [start, setStart] = useState(monthStart)
  const [end, setEnd] = useState(today)
  const [report, setReport] = useState<CoverageBordereauxReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function compute() {
    setBusy(true)
    setError(null)
    try {
      const { settlements, invoices, paymentsByInvoice } = await loadCoverageBordereauxSources(
        rt.db,
        rt.repos,
        start,
        end,
      )
      setReport(
        buildCoverageBordereaux({
          siteName: site.name,
          periodStart: start,
          periodEnd: end,
          settlements: settlements.map((p) => ({
            id: p.id,
            invoiceId: p.invoiceId,
            method: p.method,
            amountXof: p.amountXof,
            direction: p.direction,
            receivedAt: p.receivedAt,
            reference: p.reference,
            receiptNo: p.receiptNo,
            patientId: p.patientId,
            insurer: p.insurer,
          })),
          invoices: invoices.map((i) => ({
            id: i.id,
            readableId: i.readableId,
            status: i.status,
            issuedAt: i.issuedAt,
            patientId: i.patientId,
            lines: i.lines,
            coverageSnapshot: i.coverageSnapshot,
          })),
          paymentsByInvoice: new Map(
            [...paymentsByInvoice.entries()].map(([id, list]) => [
              id,
              list.map((p) => ({
                id: p.id,
                invoiceId: p.invoiceId,
                method: p.method,
                amountXof: p.amountXof,
                direction: p.direction,
                receivedAt: p.receivedAt,
                reference: p.reference,
                receiptNo: p.receiptNo,
                patientId: p.patientId,
              })),
            ]),
          ),
        }),
      )
    } catch {
      setReport(null)
      setError(S.billing.bordereauxLoadError)
    } finally {
      setBusy(false)
    }
  }

  function exportCsv() {
    if (!report) return
    downloadTextFile(
      coverageBordereauxCsv(report, currency),
      coverageBordereauxCsvFileName(report),
      'text/csv;charset=utf-8',
    )
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <Button variant="quiet" onPress={onBack}>
          <ArrowLeft size={16} aria-hidden /> {S.common.back}
        </Button>
        <div>
          <h1 className="text-xl font-semibold text-ink">{S.billing.bordereauxTitle}</h1>
          <p className="mt-1 text-sm text-muted">{S.billing.bordereauxSubtitle}</p>
        </div>
      </header>

      <div className="flex flex-wrap items-start gap-3">
        <ReportPeriod start={start} end={end} onStart={setStart} onEnd={setEnd} />
        <Button className="mt-6" variant="primary" onPress={() => void compute()} isPending={busy}>
          {busy ? S.billing.financialComputing : S.billing.financialCompute}
        </Button>
        {report && report.settlementCount > 0 ? (
          <Button className="mt-6" onPress={exportCsv}>
            <Download size={16} aria-hidden /> {S.billing.bordereauxExportCsv}
          </Button>
        ) : null}
      </div>

      {error ? (
        <p className="text-sm text-alert" role="alert">
          {error}
        </p>
      ) : null}

      {report ? <ReportBody report={report} /> : null}
    </div>
  )
}

function payerLabel(key: string): string {
  return key === BORDEREAU_UNASSIGNED ? S.billing.bordereauxUnassigned : key
}

function ReportBody({ report }: { report: CoverageBordereauxReport }) {
  const money = useMoney()
  if (report.byInsurer.length === 0) {
    return <p className="text-sm text-muted">{S.billing.bordereauxEmpty}</p>
  }

  return (
    <div className="flex flex-col gap-8">
      <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted">{S.billing.bordereauxSettledTotal}</dt>
          <dd className="text-lg font-semibold tabular-nums text-ink">
            {money(report.settledTotalXof)}
          </dd>
        </div>
        <div>
          <dt className="text-muted">{S.billing.bordereauxSettlementCount}</dt>
          <dd className="text-lg font-semibold tabular-nums text-ink">{report.settlementCount}</dd>
        </div>
        <div>
          <dt className="text-muted">{S.billing.bordereauxClaimCount}</dt>
          <dd className="text-lg font-semibold tabular-nums text-ink">{report.claimCount}</dd>
        </div>
      </dl>

      {report.byInsurer.map((insurer) => (
        <InsurerSection key={insurer.payerKey} insurer={insurer} />
      ))}
    </div>
  )
}

const TH_RIGHT = `${TH_CLASS} text-right`
const TD_AMOUNT = `${TD_CLASS} text-right tabular-nums`

function InsurerSection({ insurer }: { insurer: InsurerBordereau }) {
  const money = useMoney()
  const settlementsId = useId()
  const claimsId = useId()
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold break-words text-ink">{payerLabel(insurer.payerKey)}</h2>
        <p className="text-sm text-muted tabular-nums">
          {fmt(S.billing.bordereauxInsurerSummary, {
            settled: money(insurer.settledInPeriodXof),
            open: money(insurer.claimsOpenXof),
            claims: insurer.claims.length,
            settlements: insurer.settlements.length,
          })}
        </p>
      </div>

      {insurer.settlements.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 id={settlementsId} className="text-sm font-semibold text-ink">
            {S.billing.bordereauxSettlements}
          </h3>
          <ScrollTable labelledBy={settlementsId}>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  {S.billing.bordereauxColDate}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.billing.bordereauxColInvoice}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.billing.bordereauxColReference}
                </th>
                <th scope="col" className={TH_RIGHT}>
                  {S.billing.bordereauxColAmount}
                </th>
              </tr>
            </thead>
            <tbody>
              {insurer.settlements.map((st) => (
                <tr key={st.paymentId} className={TR_CLASS}>
                  <td className={`${TD_CLASS} tabular-nums`}>{formatRecordedDate(st.receivedAt)}</td>
                  <td className={TD_CLASS}>{st.invoiceReadableId}</td>
                  <td className={`${TD_CLASS} text-muted`}>{st.reference ?? '—'}</td>
                  <td className={`${TD_AMOUNT} font-semibold`}>{money(st.effectXof)}</td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
        </div>
      ) : null}

      {insurer.claims.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 id={claimsId} className="text-sm font-semibold text-ink">
            {S.billing.bordereauxClaims}
          </h3>
          <ScrollTable labelledBy={claimsId}>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  {S.billing.bordereauxColDate}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.billing.bordereauxColInvoice}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.billing.bordereauxColMember}
                </th>
                <th scope="col" className={TH_RIGHT}>
                  {S.billing.bordereauxColGross}
                </th>
                <th scope="col" className={TH_RIGHT}>
                  {S.billing.bordereauxColTp}
                </th>
                <th scope="col" className={TH_RIGHT}>
                  {S.billing.bordereauxColOpen}
                </th>
              </tr>
            </thead>
            <tbody>
              {insurer.claims.map((c) => (
                <tr key={c.invoiceId} className={TR_CLASS}>
                  <td className={`${TD_CLASS} tabular-nums`}>{formatRecordedDate(c.issuedAt)}</td>
                  <td className={TD_CLASS}>{c.invoiceReadableId}</td>
                  <td className={`${TD_CLASS} text-muted`}>{c.memberId ?? '—'}</td>
                  <td className={TD_AMOUNT}>{money(c.grossXof)}</td>
                  <td className={TD_AMOUNT}>{money(c.settledTpXof)}</td>
                  <td className={`${TD_AMOUNT} font-semibold ${c.balanceXof > 0 ? 'text-alert' : ''}`}>
                    {money(Math.max(0, c.balanceXof))}
                  </td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
        </div>
      ) : null}
    </section>
  )
}

/**
 * A wide table that scrolls inside itself on a phone, named by the heading above it (the `Table`
 * primitive would repeat that heading as a caption).
 */
function ScrollTable({ labelledBy, children }: { labelledBy: string; children: ReactNode }) {
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable from the keyboard
    <div tabIndex={0} role="region" aria-labelledby={labelledBy} className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  )
}
