/**
 * BILLING engine — SINGLE SOURCE OF TRUTH (SSOT) for financial computation. PURE functions,
 * no I/O and no React: totals, balance, settlement status, coverage estimate, FCFA formatting.
 *
 * ASSUMED BOUNDARY: this engine does ONLY cash-desk arithmetic — summing act prices (no legal
 * question) and settling with the payments ACTUALLY recorded. The patient/insurer split based on
 * the coverage's DECLARED `ratePercent` touches insurance law (legal review required, spec §20.6)
 * → it is only PRODUCED as a NON-CONTRACTUAL ESTIMATE (`estimateCoverageSplit`, `binding: false`),
 * never as an enforceable amount. It is the cash desk that decides what gets collected (via
 * `recordPayment`).
 *
 * CURRENCY: the CFA franc (XOF) has NO subunit → all amounts are INTEGER francs. We NEVER use a
 * float for an amount; the only roundings (rate estimate) are explicit and non-contractual.
 */
import type {
  CashClosing,
  CashClosingCount,
  InvoiceLine,
  Payment,
  PatientCoverage,
  PaymentMethod,
} from './entities'

/** True if `n` is a valid FCFA amount: finite integer ≥ 0 (no subunit, never negative). */
export function isValidXofAmount(n: number): boolean {
  return Number.isInteger(n) && n >= 0
}

/** True if `q` is a valid quantity: finite integer ≥ 1. */
export function isValidQuantity(q: number): boolean {
  return Number.isInteger(q) && q >= 1
}

/** Line total = unit price × quantity (integer FCFA). Assumes an already-validated line. */
export function lineTotalXof(line: Pick<InvoiceLine, 'unitPriceXof' | 'quantity'>): number {
  return line.unitPriceXof * line.quantity
}

/** Invoice GROSS total = sum of lines (integer FCFA). */
export function invoiceGrossXof(
  lines: readonly Pick<InvoiceLine, 'unitPriceXof' | 'quantity'>[],
): number {
  return lines.reduce((sum, l) => sum + lineTotalXof(l), 0)
}

/** Payment effect on balance: `+amount` (collection) or `−amount` (reversal). */
export function paymentEffectXof(p: Pick<Payment, 'amountXof' | 'direction'>): number {
  return p.direction === 'reversal' ? -p.amountXof : p.amountXof
}

/**
 * Amount ACTUALLY settled = sum of payment effects (collections minus reversals). May include "waiver"
 * settlements (program/indigent/third-party) that close the balance without cash collection.
 */
export function settledXof(payments: readonly Pick<Payment, 'amountXof' | 'direction'>[]): number {
  return payments.reduce((sum, p) => sum + paymentEffectXof(p), 0)
}

/** Invoice balance due = gross − settled (may be negative if overpaid). */
export function invoiceBalanceXof(
  lines: readonly Pick<InvoiceLine, 'unitPriceXof' | 'quantity'>[],
  payments: readonly Pick<Payment, 'amountXof' | 'direction'>[],
): number {
  return invoiceGrossXof(lines) - settledXof(payments)
}

/** Derived settlement status (never stored — SSOT = payment register). */
export type SettlementStatus = 'unpaid' | 'partial' | 'paid' | 'overpaid'

export function settlementStatus(
  lines: readonly Pick<InvoiceLine, 'unitPriceXof' | 'quantity'>[],
  payments: readonly Pick<Payment, 'amountXof' | 'direction'>[],
): SettlementStatus {
  const gross = invoiceGrossXof(lines)
  const settled = settledXof(payments)
  // Zero-total invoice (all free acts): nothing due → PAID (a positive payment on top = overpaid).
  // Tested BEFORE `settled <= 0` to avoid showing "due" on 0 owed (otherwise inconsistent with UI
  // balance color, which relies on balance === 0).
  if (gross === 0) return settled > 0 ? 'overpaid' : 'paid'
  if (settled <= 0) return 'unpaid'
  if (settled < gross) return 'partial'
  if (settled === gross) return 'paid'
  return 'overpaid'
}

/**
 * Mobile money operators the till offers, as data in one place: the id is what a payment
 * stores, the name is the brand as it is written everywhere. Any operator not listed is recorded as
 * {@link OTHER_MOBILE_MONEY_OPERATOR}, with its transaction reference. Offering another one is a line
 * here.
 */
export const MOBILE_MONEY_OPERATORS: readonly { id: string; name: string }[] = [
  { id: 'orange-money', name: 'Orange Money' },
  { id: 'moov-money', name: 'Moov Money' },
  { id: 'wave', name: 'Wave' },
  { id: 'mtn-momo', name: 'MTN MoMo' },
]

/** The operator id for any mobile money service not in {@link MOBILE_MONEY_OPERATORS}. */
export const OTHER_MOBILE_MONEY_OPERATOR = 'other'

/** Mobile money and insurer third-party payments need a traceable reference (offline recording). */
export function paymentMethodRequiresReference(method: PaymentMethod): boolean {
  return method === 'mobile-money' || method === 'insurance-tp'
}

/**
 * NON-CONTRACTUAL estimate of patient / coverage split, from DECLARED coverage. Always `binding: false`:
 * entry aid only, never an enforceable amount (see header).
 */
export interface CoverageEstimate {
  /** Invoice gross total (reminder). */
  grossXof: number
  /** Estimated covered share (insurer / program / waiver). */
  coveredEstimateXof: number
  /** Estimated patient share (= gross − covered). */
  patientShareEstimateXof: number
  /** Insurance coverage WITHOUT a declared rate → not estimable (patient share = full amount by default). */
  rateUnknown: boolean
  /** A ceiling capped the covered share (patient pays more than copay alone). */
  ceilingApplied: boolean
  /** Declared third-party billing: insurer pays the facility directly (otherwise patient pays upfront). */
  directBilling: boolean
  /** INVARIANT: always `false`. Explicit mark that the split is NOT an enforceable calculation. */
  binding: false
}

/**
 * Computes the split estimate. Rules (all NON-contractual):
 * - no coverage / self-pay → patient pays all;
 * - program / indigent waiver → patient share 0 (act traced, settled via "waiver");
 * - insurance (AMO / mutual / other): no rate → not estimable (patient = full); with rate →
 *   covered = round(gross × rate%), capped by ceiling if any; patient = gross − covered.
 */
export function estimateCoverageSplit(grossXof: number, coverage?: PatientCoverage): CoverageEstimate {
  const base: CoverageEstimate = {
    grossXof,
    coveredEstimateXof: 0,
    patientShareEstimateXof: grossXof,
    rateUnknown: false,
    ceilingApplied: false,
    directBilling: coverage?.directBilling === true,
    binding: false,
  }

  if (!coverage || coverage.type === 'self-pay') return base

  if (coverage.type === 'program' || coverage.type === 'indigent') {
    return { ...base, coveredEstimateXof: grossXof, patientShareEstimateXof: 0 }
  }

  // Insurance: amo / mutual / other.
  // A rate outside [0, 100] is CORRUPT data, not a rate: refuse to estimate rather than produce a
  // false figure. `parsePercent` (coverage.ts) bounds entry, but `coverage` is a replicated patient
  // field, so a record from another workstation or an older version can arrive without passing
  // through the form. Fall back to `rateUnknown` (patient = full) rather than capping at 100%:
  // capping would tell the cashier insurance covers everything based on aberrant data.
  const ratePercent = coverage.ratePercent
  if (ratePercent == null || !Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > 100) {
    return { ...base, rateUnknown: true }
  }

  const rawCovered = Math.round((grossXof * ratePercent) / 100)
  // Ceiling MUST be integer (FCFA invariant): `Math.floor` as defense if legacy data carries a decimal
  // ceiling → never fractional covered/patient share (entry is otherwise hardened to integer in `coverage.ts`).
  const ceiling = coverage.ceilingXof != null ? Math.floor(coverage.ceilingXof) : undefined
  // Second guard: a negative legacy ceiling would push covered share below zero.
  const covered = Math.max(0, ceiling != null ? Math.min(rawCovered, ceiling) : rawCovered)
  return {
    ...base,
    coveredEstimateXof: covered,
    patientShareEstimateXof: grossXof - covered,
    ceilingApplied: ceiling != null && rawCovered > ceiling,
  }
}

/**
 * Formats an integer FCFA amount in French locale style: thousands separator = space, suffix "FCFA".
 * ASCII space (deterministic for tests, unlike `Intl` thin non-breaking space). E.g. `12500` → "12 500 FCFA",
 * `-500` → "-500 FCFA".
 */
export function formatXof(n: number): string {
  const sign = n < 0 ? '-' : ''
  const digits = Math.abs(Math.trunc(n))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return `${sign}${digits} FCFA`
}

// ── Daily cash closing ───────────────────────────────────────────────────────

/**
 * Station series encoded in a receipt number (`R-2026-P03-000123` → `P03`). Null when the string
 * is not a workstation receipt number.
 */
export function receiptStationSeries(receiptNo: string): string | null {
  const parts = receiptNo.split('-')
  // R-<year>-<series>-<sequence> — series may be P03 or X0F3C, never itself contain a hyphen.
  if (parts.length !== 4 || parts[0] !== 'R') return null
  const series = parts[2]
  return series.length > 0 ? series : null
}

/** Local calendar day of an ISO instant (`YYYY-MM-DD`), for the workstation that closes. */
export function calendarDayLocal(iso: string): string {
  const d = new Date(iso)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * The payments a workstation's closing of `businessDate` counts: those of that day, and those taken
 * on an earlier day AFTER that day was closed and that no later closing counted yet — the screen
 * tells a cashier collecting after the close that it counts « pour la prochaine clôture ». Only the
 * workstation's own series. A payment of an earlier day that was never closed stays with its day.
 */
export function paymentsForClosing<P extends Pick<Payment, 'receivedAt' | 'receiptNo'>>(
  payments: readonly P[],
  closings: readonly Pick<CashClosing, 'businessDate' | 'closedAt'>[],
  opts: { businessDate: string; stationSeries: string },
): P[] {
  const byDay = new Map(closings.map((c) => [c.businessDate, c]))
  const later = [...closings].sort((a, b) => a.businessDate.localeCompare(b.businessDate))
  return payments.filter((p) => {
    if (receiptStationSeries(p.receiptNo) !== opts.stationSeries) return false
    const day = calendarDayLocal(p.receivedAt)
    if (day === opts.businessDate) {
      // Taken today after today's closing: the next closing counts it, not this one.
      const own = byDay.get(day)
      return !own || p.receivedAt <= own.closedAt
    }
    if (day > opts.businessDate) return false
    const own = byDay.get(day)
    // Its own day was never closed, or closed after it: that closing counted it.
    if (!own || p.receivedAt <= own.closedAt) return false
    // Taken after its day closed: counted by the first closing of a later day.
    const next = later.find((c) => c.businessDate > day)
    return next ? next.businessDate === opts.businessDate : true
  })
}

/** Net by payment method (collections − reversals) for a set of payments. */
export function paymentNetByMethod(
  payments: readonly Pick<Payment, 'method' | 'amountXof' | 'direction'>[],
): Map<PaymentMethod, number> {
  const byMethod = new Map<PaymentMethod, number>()
  for (const p of payments) {
    byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + paymentEffectXof(p))
  }
  return byMethod
}

/**
 * Methods whose amount never reaches the desk: a third-party share is owed by the
 * insurer, to be claimed later; a waiver is not paid at all. Neither is in the drawer or on an
 * operator's statement, so the closing never asks the cashier to count them.
 */
const NOT_COLLECTED_AT_DESK: ReadonlySet<PaymentMethod> = new Set(['insurance-tp', 'waiver'])

/** True when a payment by this method is money the desk holds at closing (cash, mobile money…). */
export function paymentMethodCollectedAtDesk(method: PaymentMethod): boolean {
  return !NOT_COLLECTED_AT_DESK.has(method)
}

/**
 * Expected closing lines for a workstation's day — the methods the desk collects only. Cash is
 * always present (even at 0) so the drawer count has a place to land; other methods appear only
 * when the journal moved them.
 */
export function expectedCashClosingCounts(
  payments: readonly Pick<Payment, 'method' | 'amountXof' | 'direction'>[],
): CashClosingCount[] {
  const nets = paymentNetByMethod(payments)
  const methods: PaymentMethod[] = ['cash']
  for (const method of nets.keys()) {
    if (method !== 'cash' && paymentMethodCollectedAtDesk(method)) methods.push(method)
  }
  return methods.map((method) => ({
    method,
    expectedXof: nets.get(method) ?? 0,
    // Prefill: the cashier confirms the ledger; they change a line only when the drawer differs.
    countedXof: Math.max(0, nets.get(method) ?? 0),
  }))
}

/**
 * What the day recorded without collecting it, net by method: the insurers' shares to
 * claim and the waivers granted. Shown beside the closing, never counted. Methods that netted to
 * zero are left out.
 */
export function uncollectedDayTotals(
  payments: readonly Pick<Payment, 'method' | 'amountXof' | 'direction'>[],
): { method: PaymentMethod; amountXof: number }[] {
  return [...paymentNetByMethod(payments)]
    .filter(([method, net]) => !paymentMethodCollectedAtDesk(method) && net !== 0)
    .map(([method, amountXof]) => ({ method, amountXof }))
}

/** True when any counted amount differs from the journal expectation. */
export function cashClosingHasVariance(
  counts: readonly Pick<CashClosingCount, 'expectedXof' | 'countedXof'>[],
): boolean {
  return counts.some((c) => c.countedXof !== c.expectedXof)
}

/** Sum of (counted − expected) across methods — the day's overall drawer gap. */
export function cashClosingVarianceTotal(
  counts: readonly Pick<CashClosingCount, 'expectedXof' | 'countedXof'>[],
): number {
  return counts.reduce((sum, c) => sum + (c.countedXof - c.expectedXof), 0)
}

// ── Outstanding balances by patient ──────────────────────────────────────────

/** One issued invoice that still carries a positive balance — input to the patient roll-up. */
export interface OutstandingInvoiceSlice {
  patientId: string
  invoiceId: string
  readableId: string
  issuedAt: string
  balanceXof: number
}

/** One patient's open debt: sum of remaining balances across their unpaid / partial invoices. */
export interface PatientOutstandingBalance {
  patientId: string
  balanceXof: number
  invoiceCount: number
  /** Oldest open invoice's issue date — how long the debt has been sitting. */
  oldestIssuedAt: string
  invoices: {
    invoiceId: string
    readableId: string
    issuedAt: string
    balanceXof: number
  }[]
}

/**
 * Groups open invoice balances by patient. Largest debt first; within a patient, oldest
 * invoice first so follow-up starts with what has been waiting longest. Pure: the caller supplies
 * already-filtered positive balances (void and settled invoices stay out).
 */
export function aggregatePatientOutstandingBalances(
  outstanding: readonly OutstandingInvoiceSlice[],
): PatientOutstandingBalance[] {
  const byPatient = new Map<string, OutstandingInvoiceSlice[]>()
  for (const row of outstanding) {
    if (row.balanceXof <= 0) continue
    const list = byPatient.get(row.patientId)
    if (list) list.push(row)
    else byPatient.set(row.patientId, [row])
  }

  const result: PatientOutstandingBalance[] = []
  for (const [patientId, slices] of byPatient) {
    const invoices = [...slices]
      .sort((a, b) => (a.issuedAt < b.issuedAt ? -1 : a.issuedAt > b.issuedAt ? 1 : 0))
      .map((s) => ({
        invoiceId: s.invoiceId,
        readableId: s.readableId,
        issuedAt: s.issuedAt,
        balanceXof: s.balanceXof,
      }))
    result.push({
      patientId,
      balanceXof: invoices.reduce((sum, i) => sum + i.balanceXof, 0),
      invoiceCount: invoices.length,
      oldestIssuedAt: invoices[0].issuedAt,
      invoices,
    })
  }

  return result.sort((a, b) => {
    if (a.balanceXof !== b.balanceXof) return b.balanceXof - a.balanceXof
    return a.patientId.localeCompare(b.patientId)
  })
}

/** Facility-wide remaining receivables from a patient roll-up. */
export function facilityOutstandingTotalXof(
  rows: readonly Pick<PatientOutstandingBalance, 'balanceXof'>[],
): number {
  return rows.reduce((sum, r) => sum + r.balanceXof, 0)
}
