import { useId, useState } from 'react'
import { ArrowLeft, Download } from 'lucide-react'
import { Button, TD_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { todayLocalIso } from '@/core/clock'
import { downloadTextFile } from '@/ui/common/download'
import { loadFinancialReportSources } from '@/repo/billing'
import { listPatientOutstandingBalances } from '@/repo/cashQueue'
import {
  buildFinancialReport,
  financialCsvFileName,
  financialJournalCsv,
  type FinancialReport,
} from '@/reports/financial'
import { paymentMethodLabel, tariffCategoryLabel } from './billingLabels'
import { ReportPeriod } from './ReportPeriod'
import { staffName } from '@/auth/practitioners'
import type { PaymentMethod, TariffCategory } from '@kenelafia/domain/entities'
import { useCurrency, useMoney } from '@/ui/common/money'

/** The report's key for takings no clinician or issuer can be credited with (`reports/financial.ts`). */
const UNASSIGNED = 'unassigned'

/**
 * Financial report + CSV journal export. Offline aggregates from the sealed payment and invoice
 * journals; outstanding balances reuse the patient balances roll-up.
 */
export function FinancialReportPanel({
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
  const [result, setResult] = useState<{
    report: FinancialReport
    /** Account id → name, for the takings credited to each clinician. */
    clinicianNames: ReadonlyMap<string, string>
  } | null>(null)
  const report = result?.report ?? null
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function compute() {
    setBusy(true)
    setError(null)
    try {
      const [{ payments, invoices, encounterPractitioner }, outstanding] = await Promise.all([
        loadFinancialReportSources(rt.db, rt.repos, rt.readGuard, start, end),
        listPatientOutstandingBalances(rt.db, rt.repos),
      ])
      const built = buildFinancialReport({
        siteName: site.name,
        periodStart: start,
        periodEnd: end,
        payments: payments.map((p) => ({
          id: p.id,
          invoiceId: p.invoiceId,
          method: p.method,
          amountXof: p.amountXof,
          direction: p.direction,
          receivedAt: p.receivedAt,
          createdBy: p.createdBy,
          receiptNo: p.receiptNo,
          patientId: p.patientId,
        })),
        invoices: invoices.map((i) => ({
          id: i.id,
          status: i.status,
          issuedAt: i.issuedAt,
          lines: i.lines,
          encounterId: i.encounterId,
          createdBy: i.createdBy,
        })),
        encounterPractitioner,
        outstanding,
      })
      // The report credits takings to an account id; the reader needs the person's name.
      const clinicianNames = new Map<string, string>()
      for (const { key } of built.byClinician) {
        if (key === UNASSIGNED) continue
        const name = await staffName(rt, key)
        if (name) clinicianNames.set(key, name)
      }
      setResult({ report: built, clinicianNames })
    } catch {
      setResult(null)
      setError(S.billing.financialLoadError)
    } finally {
      setBusy(false)
    }
  }

  function exportCsv() {
    if (!report) return
    downloadTextFile(
      financialJournalCsv(report, currency),
      financialCsvFileName(report),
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
          <h1 className="text-xl font-semibold text-ink">{S.billing.financialTitle}</h1>
          <p className="mt-1 text-sm text-muted">{S.billing.financialSubtitle}</p>
        </div>
      </header>

      <div className="flex flex-wrap items-start gap-3">
        <ReportPeriod start={start} end={end} onStart={setStart} onEnd={setEnd} />
        <Button className="mt-6" variant="primary" onPress={() => void compute()} isPending={busy}>
          {busy ? S.billing.financialComputing : S.billing.financialCompute}
        </Button>
        {report ? (
          <Button className="mt-6" onPress={exportCsv}>
            <Download size={16} aria-hidden /> {S.billing.financialExportCsv}
          </Button>
        ) : null}
      </div>

      {error ? (
        <p className="text-sm text-alert" role="alert">
          {error}
        </p>
      ) : null}

      {result ? <ReportBody report={result.report} clinicianNames={result.clinicianNames} /> : null}
    </div>
  )
}

function ReportBody({
  report,
  clinicianNames,
}: {
  report: FinancialReport
  clinicianNames: ReadonlyMap<string, string>
}) {
  const money = useMoney()
  if (report.journal.length === 0 && report.billedByCategory.length === 0) {
    return <p className="text-sm text-muted">{S.billing.financialEmpty}</p>
  }

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {/* The one big figure of the report: what the till took over the period. */}
      <div>
        <p className="text-sm text-muted">{S.billing.financialCollected}</p>
        <p className="text-2xl font-semibold tabular-nums text-ink">{money(report.collectedTotalXof)}</p>
      </div>

      <AmountTable
        title={S.billing.financialByMethod}
        rows={report.byMethod.map((r) => ({
          id: r.key,
          label: paymentMethodLabel(r.key as PaymentMethod),
          amountXof: r.amountXof,
        }))}
      />
      <AmountTable
        title={S.billing.financialByCategory}
        rows={report.billedByCategory.map((r) => ({
          id: r.key,
          label: tariffCategoryLabel(r.key as TariffCategory),
          amountXof: r.amountXof,
        }))}
      />
      <AmountTable
        title={S.billing.financialByClinician}
        rows={report.byClinician.map((r) => ({
          id: r.key,
          label:
            r.key === UNASSIGNED
              ? S.billing.financialUnassigned
              : (clinicianNames.get(r.key) ?? S.billing.financialUnknownClinician),
          amountXof: r.amountXof,
        }))}
      />

      <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-muted">{S.billing.financialCoverage}</dt>
          <dd className="font-semibold tabular-nums text-ink">{money(report.coverageCollectedXof)}</dd>
        </div>
        <div>
          <dt className="text-muted">{S.billing.financialWaiver}</dt>
          <dd className="font-semibold tabular-nums text-ink">{money(report.waiverCollectedXof)}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-muted">{S.billing.financialOutstanding}</dt>
          <dd className="font-semibold tabular-nums text-alert">
            {fmt(S.billing.financialOutstandingSummary, {
              patients: report.outstandingPatients,
              total: money(report.outstandingTotalXof),
            })}
          </dd>
        </div>
      </dl>
    </div>
  )
}

function AmountTable({
  title,
  rows,
}: {
  title: string
  rows: { id: string; label: string; amountXof: number }[]
}) {
  const money = useMoney()
  const headingId = useId()
  if (rows.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <h2 id={headingId} className="text-base font-semibold text-ink">
        {title}
      </h2>
      <table aria-labelledby={headingId} className="w-full border-collapse text-sm">
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={TR_CLASS}>
              <th scope="row" className={`${TD_CLASS} text-left font-normal`}>
                {r.label}
              </th>
              <td className={`${TD_CLASS} text-right font-semibold tabular-nums`}>
                {money(r.amountXof)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
