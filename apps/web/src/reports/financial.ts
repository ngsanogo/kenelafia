/**
 * Facility financial aggregates and receipt CSV (pure). Settlement is derived from the payment
 * journal only; amounts are integers, in smallest units of the facility's currency.
 */
import { toMajorUnits } from '@kenelafia/api-contract'
import {
  facilityOutstandingTotalXof,
  paymentEffectXof,
  paymentMethodCollectedAtDesk,
  type PatientOutstandingBalance,
} from '@kenelafia/domain/billing'
import type { InvoiceLine, PaymentMethod } from '@kenelafia/domain/entities'
import { csvAmountHeading, csvRow } from './csv'

interface FinancialPaymentSlice {
  id: string
  invoiceId: string
  method: PaymentMethod
  amountXof: number
  direction: 'in' | 'reversal'
  receivedAt: string
  /** Who recorded the payment (SyncMeta.createdBy) — fallback when no encounter clinician. */
  createdBy: string
  receiptNo?: string
  patientId: string
}

interface FinancialInvoiceSlice {
  id: string
  status: 'issued' | 'void'
  issuedAt: string
  lines: readonly Pick<InvoiceLine, 'label' | 'category' | 'unitPriceXof' | 'quantity'>[]
  encounterId?: string
  createdBy: string
}

export interface FinancialReportInput {
  siteName: string
  periodStart: string
  periodEnd: string
  payments: readonly FinancialPaymentSlice[]
  invoices: readonly FinancialInvoiceSlice[]
  /** encounterId → practitioner user id (clinician attribution for billed acts). */
  encounterPractitioner: ReadonlyMap<string, string>
  outstanding: readonly Pick<PatientOutstandingBalance, 'patientId' | 'balanceXof' | 'invoiceCount'>[]
}

interface FinancialAmountRow {
  key: string
  amountXof: number
}

export interface FinancialReport {
  siteName: string
  periodStart: string
  periodEnd: string
  /**
   * Net desk collections (cash, mobile money…): insurer share and waiver are reported apart —
   * owed / not paid, not collected.
   */
  collectedTotalXof: number
  byMethod: FinancialAmountRow[]
  billedByCategory: FinancialAmountRow[]
  /**
   * Desk collections by encounter clinician when present, else invoice issuer, else `unassigned`.
   */
  byClinician: FinancialAmountRow[]
  coverageCollectedXof: number
  waiverCollectedXof: number
  /** Point-in-time open balances (not period-filtered). */
  outstandingPatients: number
  outstandingTotalXof: number
  journal: FinancialPaymentSlice[]
}

function dayOf(iso: string): string {
  return iso.slice(0, 10)
}

function inPeriod(iso: string, start: string, end: string): boolean {
  const d = dayOf(iso)
  return d >= start && d <= end
}

function addAmount(map: Map<string, number>, key: string, delta: number): void {
  map.set(key, (map.get(key) ?? 0) + delta)
}

function toSortedRows(map: Map<string, number>): FinancialAmountRow[] {
  return [...map.entries()]
    .map(([key, amountXof]) => ({ key, amountXof }))
    .sort((a, b) => {
      if (a.amountXof !== b.amountXof) return b.amountXof - a.amountXof
      return a.key.localeCompare(b.key)
    })
}

function lineGross(line: Pick<InvoiceLine, 'unitPriceXof' | 'quantity'>): number {
  return line.unitPriceXof * line.quantity
}

/** Outstanding balances are today's open debts — not a period sum. */
export function buildFinancialReport(input: FinancialReportInput): FinancialReport {
  const journal = input.payments.filter((p) =>
    inPeriod(p.receivedAt, input.periodStart, input.periodEnd),
  )

  const byMethod = new Map<string, number>()
  const byClinician = new Map<string, number>()
  let collectedTotalXof = 0
  let coverageCollectedXof = 0
  let waiverCollectedXof = 0

  const invoiceById = new Map(input.invoices.map((i) => [i.id, i]))

  for (const p of journal) {
    const effect = paymentEffectXof(p)
    addAmount(byMethod, p.method, effect)
    if (p.method === 'insurance-tp') coverageCollectedXof += effect
    if (p.method === 'waiver') waiverCollectedXof += effect
    if (!paymentMethodCollectedAtDesk(p.method)) continue
    collectedTotalXof += effect

    const invoice = invoiceById.get(p.invoiceId)
    let clinician = 'unassigned'
    if (invoice?.encounterId) {
      clinician = input.encounterPractitioner.get(invoice.encounterId) ?? invoice.createdBy
    } else if (invoice) {
      clinician = invoice.createdBy
    } else if (p.createdBy) {
      clinician = p.createdBy
    }
    addAmount(byClinician, clinician, effect)
  }

  const byCategory = new Map<string, number>()
  for (const inv of input.invoices) {
    if (inv.status === 'void') continue
    if (!inPeriod(inv.issuedAt, input.periodStart, input.periodEnd)) continue
    for (const line of inv.lines) {
      addAmount(byCategory, line.category, lineGross(line))
    }
  }

  return {
    siteName: input.siteName,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    collectedTotalXof,
    byMethod: toSortedRows(byMethod),
    billedByCategory: toSortedRows(byCategory),
    byClinician: toSortedRows(byClinician),
    coverageCollectedXof,
    waiverCollectedXof,
    outstandingPatients: input.outstanding.length,
    outstandingTotalXof: facilityOutstandingTotalXof(input.outstanding),
    journal,
  }
}

/** One CSV row per payment; signed amounts (reversals negative); semicolon via `./csv`. */
export function financialJournalCsv(report: FinancialReport, currency: string): string {
  const header = csvRow([
    'receivedAt',
    'receiptNo',
    'invoiceId',
    'patientId',
    'method',
    'direction',
    csvAmountHeading('amount', currency),
    csvAmountHeading('effect', currency),
    'recordedBy',
  ])
  const rows = report.journal.map((p) =>
    csvRow([
      p.receivedAt,
      p.receiptNo ?? '',
      p.invoiceId,
      p.patientId,
      p.method,
      p.direction,
      toMajorUnits(p.amountXof, currency),
      toMajorUnits(paymentEffectXof(p), currency),
      p.createdBy,
    ]),
  )
  return [header, ...rows].join('\n')
}

export function financialCsvFileName(report: FinancialReport): string {
  return `recettes-${report.periodStart}_${report.periodEnd}.csv`
}
