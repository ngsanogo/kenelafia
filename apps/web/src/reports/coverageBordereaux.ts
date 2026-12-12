/**
 * Coverage bordereaux by insurer and period (pure). Groups `insurance-tp` settlements and
 * insurance-covered invoices by the organisation named on each settlement, else the frozen
 * coverage payer on its invoice — local journals only.
 */
import { toMajorUnits } from '@kenelafia/api-contract'
import { invoiceBalanceXof, invoiceGrossXof, paymentEffectXof } from '@kenelafia/domain/billing'
import { isInsuranceCoverage } from '@kenelafia/domain/coverage'
import type {
  InvoiceLine,
  PatientCoverage,
  PaymentDirection,
  PaymentMethod,
} from '@kenelafia/domain/entities'
import { csvAmountHeading, csvRow } from './csv'

/** Key used when an insurance-tp payment names no insurer, and neither does its invoice. */
export const BORDEREAU_UNASSIGNED = 'unassigned'

interface BordereauPaymentSlice {
  id: string
  invoiceId: string
  method: PaymentMethod
  amountXof: number
  direction: PaymentDirection
  receivedAt: string
  reference?: string
  receiptNo?: string
  patientId: string
  /** The organisation the cashier named on the settlement (`Payment.insurer`). */
  insurer?: string
}

interface BordereauInvoiceSlice {
  id: string
  readableId: string
  status: 'issued' | 'void'
  issuedAt: string
  patientId: string
  lines: readonly Pick<InvoiceLine, 'unitPriceXof' | 'quantity'>[]
  coverageSnapshot?: PatientCoverage
}

export interface CoverageBordereauxInput {
  siteName: string
  periodStart: string
  periodEnd: string
  /** All `insurance-tp` payments whose `receivedAt` day falls in the period. */
  settlements: readonly BordereauPaymentSlice[]
  /** Invoices needed for payer attribution and the claims list (issued in period and/or settled). */
  invoices: readonly BordereauInvoiceSlice[]
  /**
   * Every payment on claim/settlement invoices (any method, any date) — for third-party net and
   * open balance per claim. Not period-filtered.
   */
  paymentsByInvoice: ReadonlyMap<string, readonly BordereauPaymentSlice[]>
}

/** One third-party collection (or its reversal) attributed to an insurer. */
interface BordereauSettlementLine {
  paymentId: string
  receivedAt: string
  invoiceId: string
  invoiceReadableId: string
  patientId: string
  memberId?: string
  reference?: string
  receiptNo?: string
  direction: PaymentDirection
  amountXof: number
  effectXof: number
}

/** One insurance-covered invoice on the period bordereau. */
interface BordereauClaimLine {
  invoiceId: string
  invoiceReadableId: string
  patientId: string
  memberId?: string
  issuedAt: string
  grossXof: number
  /** Net of all `insurance-tp` payments on this invoice (any date). */
  settledTpXof: number
  /** Remaining balance on the invoice (gross − all settlements). */
  balanceXof: number
}

export interface InsurerBordereau {
  /** Display / grouping key: payer name, coverage type when unnamed, or {@link BORDEREAU_UNASSIGNED}. */
  payerKey: string
  coverageType?: PatientCoverage['type']
  settlements: BordereauSettlementLine[]
  /** Net of settlements in the period (collections − reversals). */
  settledInPeriodXof: number
  claims: BordereauClaimLine[]
  /** Sum of open balances on the period's claims. */
  claimsOpenXof: number
}

export interface CoverageBordereauxReport {
  siteName: string
  periodStart: string
  periodEnd: string
  byInsurer: InsurerBordereau[]
  /** Net of every insurance-tp settlement in the period. */
  settledTotalXof: number
  claimCount: number
  settlementCount: number
}

function dayOf(iso: string): string {
  return iso.slice(0, 10)
}

function inPeriod(iso: string, start: string, end: string): boolean {
  const d = dayOf(iso)
  return d >= start && d <= end
}

/** Named payer, else coverage type for insurance rows, else unassigned. */
export function bordereauPayerKey(coverage?: PatientCoverage): string {
  if (!coverage || !isInsuranceCoverage(coverage.type)) return BORDEREAU_UNASSIGNED
  const payer = coverage.payer?.trim()
  if (payer) return payer
  return coverage.type
}

function tpNet(payments: readonly BordereauPaymentSlice[]): number {
  let net = 0
  for (const p of payments) {
    if (p.method === 'insurance-tp') net += paymentEffectXof(p)
  }
  return net
}

/** Settlements (`insurance-tp`) and claims (insurance invoices) for a period, grouped by insurer. */
export function buildCoverageBordereaux(input: CoverageBordereauxInput): CoverageBordereauxReport {
  const invoiceById = new Map(input.invoices.map((i) => [i.id, i]))
  const buckets = new Map<
    string,
    {
      coverageType?: PatientCoverage['type']
      settlements: BordereauSettlementLine[]
      claims: BordereauClaimLine[]
    }
  >()

  function bucket(key: string, coverageType?: PatientCoverage['type']) {
    let b = buckets.get(key)
    if (!b) {
      b = { coverageType, settlements: [], claims: [] }
      buckets.set(key, b)
    } else if (!b.coverageType && coverageType) {
      b.coverageType = coverageType
    }
    return b
  }

  for (const p of input.settlements) {
    if (p.method !== 'insurance-tp') continue
    if (!inPeriod(p.receivedAt, input.periodStart, input.periodEnd)) continue
    const invoice = invoiceById.get(p.invoiceId)
    const coverage = invoice?.coverageSnapshot
    // Cashier-named insurer first; else coverage frozen on the invoice.
    const key = p.insurer?.trim() || bordereauPayerKey(coverage)
    const type = coverage && isInsuranceCoverage(coverage.type) ? coverage.type : undefined
    const b = bucket(key, type)
    b.settlements.push({
      paymentId: p.id,
      receivedAt: p.receivedAt,
      invoiceId: p.invoiceId,
      invoiceReadableId: invoice?.readableId ?? p.invoiceId,
      patientId: p.patientId,
      memberId: coverage?.memberId?.trim() || undefined,
      reference: p.reference,
      receiptNo: p.receiptNo,
      direction: p.direction,
      amountXof: p.amountXof,
      effectXof: paymentEffectXof(p),
    })
  }

  for (const inv of input.invoices) {
    if (inv.status === 'void') continue
    if (!inPeriod(inv.issuedAt, input.periodStart, input.periodEnd)) continue
    const coverage = inv.coverageSnapshot
    if (!coverage || !isInsuranceCoverage(coverage.type)) continue

    const allPayments = input.paymentsByInvoice.get(inv.id) ?? []
    const balanceXof = invoiceBalanceXof(inv.lines, allPayments)
    const key = bordereauPayerKey(coverage)
    const b = bucket(key, coverage.type)
    b.claims.push({
      invoiceId: inv.id,
      invoiceReadableId: inv.readableId,
      patientId: inv.patientId,
      memberId: coverage.memberId?.trim() || undefined,
      issuedAt: inv.issuedAt,
      grossXof: invoiceGrossXof(inv.lines),
      settledTpXof: tpNet(allPayments),
      balanceXof,
    })
  }

  const byInsurer: InsurerBordereau[] = [...buckets.entries()]
    .map(([payerKey, b]) => {
      const settlements = [...b.settlements].sort((a, c) =>
        a.receivedAt < c.receivedAt ? -1 : a.receivedAt > c.receivedAt ? 1 : 0,
      )
      const claims = [...b.claims].sort((a, c) =>
        a.issuedAt < c.issuedAt ? -1 : a.issuedAt > c.issuedAt ? 1 : 0,
      )
      return {
        payerKey,
        coverageType: b.coverageType,
        settlements,
        settledInPeriodXof: settlements.reduce((sum, s) => sum + s.effectXof, 0),
        claims,
        claimsOpenXof: claims.reduce((sum, c) => sum + Math.max(0, c.balanceXof), 0),
      }
    })
    .sort((a, b) => {
      if (a.settledInPeriodXof !== b.settledInPeriodXof) {
        return b.settledInPeriodXof - a.settledInPeriodXof
      }
      return a.payerKey.localeCompare(b.payerKey)
    })

  return {
    siteName: input.siteName,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    byInsurer,
    settledTotalXof: byInsurer.reduce((sum, b) => sum + b.settledInPeriodXof, 0),
    claimCount: byInsurer.reduce((sum, b) => sum + b.claims.length, 0),
    settlementCount: byInsurer.reduce((sum, b) => sum + b.settlements.length, 0),
  }
}

/** One CSV row per settlement; semicolon-separated via `./csv` (same as receipt journal). */
export function coverageBordereauxCsv(report: CoverageBordereauxReport, currency: string): string {
  const header = csvRow([
    'payer',
    'receivedAt',
    'receiptNo',
    'invoiceReadableId',
    'patientId',
    'memberId',
    'reference',
    'direction',
    csvAmountHeading('amount', currency),
    csvAmountHeading('effect', currency),
  ])
  const rows: string[] = []
  for (const insurer of report.byInsurer) {
    for (const s of insurer.settlements) {
      rows.push(
        csvRow([
          insurer.payerKey,
          s.receivedAt,
          s.receiptNo ?? '',
          s.invoiceReadableId,
          s.patientId,
          s.memberId ?? '',
          s.reference ?? '',
          s.direction,
          toMajorUnits(s.amountXof, currency),
          toMajorUnits(s.effectXof, currency),
        ]),
      )
    }
  }
  return [header, ...rows].join('\n')
}

export function coverageBordereauxCsvFileName(report: CoverageBordereauxReport): string {
  return `bordereaux-${report.periodStart}_${report.periodEnd}.csv`
}
