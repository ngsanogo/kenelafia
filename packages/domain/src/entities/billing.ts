import type { SyncMeta } from '../syncMeta'
import type { PatientCoverage } from './patient'

// ─────────────────────────────────────────────────────────────────────────────
// Billing & cash desk — driven by structured coverage.
// ─────────────────────────────────────────────────────────────────────────────

/** Category of a priced act (display grouping; future accounting link). */
export type TariffCategory =
  | 'consultation'
  | 'procedure' // technical act / care
  | 'investigation' // laboratory / imaging tests
  | 'medication' // dispensing
  | 'other'

/**
 * Site tariff CATALOG line — EDITABLE configuration data (each site sets its prices), not a
 * compiled constant. Persisted as entity (flow category `config`). `priceXof` is an INTEGER
 * number of smallest units of the facility's currency: the name dates from the one currency there was.
 */
export interface Tariff extends SyncMeta {
  kind: 'Tariff'
  /** Stable site short code (e.g. `CONSULT-GEN`) — readable business key, unique among active. */
  code: string
  label: string
  category: TariffCategory
  /** Unit price — INTEGER ≥ 0, in smallest units of the facility's currency. */
  priceXof: number
  /** Retired tariff (`false`) kept for history but no longer offered for entry. */
  active: boolean
}

/**
 * INVOICE line — FROZEN snapshot at issuance. Price is COPIED from catalog at issuance (never live-linked):
 * later grid changes never rewrite past invoices. Line may be free-form (no `tariffCode`).
 */
export interface InvoiceLine {
  /** Source tariff if from catalog (traceability); absent for free-form line. */
  tariffCode?: string
  label: string
  category: TariffCategory
  /** FROZEN unit price (INTEGER, smallest units). */
  unitPriceXof: number
  /** Quantity — INTEGER ≥ 1. */
  quantity: number
}

/**
 * Invoice status. DPI has NO persisted draft: invoice is assembled on screen then ISSUED in one gesture
 * (creation = issuance, frozen lines + coverage snapshot). `void` = cancelled but KEPT (financial audit,
 * never destroyed). SETTLEMENT (paid / partial) is NOT a field: it DERIVES from payments (single source =
 * cash register).
 */
export type InvoiceStatus = 'issued' | 'void'

/**
 * INVOICE. Issued at once for a patient (and optional encounter). All amounts are INTEGERS in smallest units
 * of `currency`.
 * `coverageSnapshot` is a FROZEN copy of patient coverage at issuance — never live-linked, so invoice
 * stays accurate if coverage changes.
 */
export interface Invoice extends SyncMeta {
  kind: 'Invoice'
  patientId: string
  /** Attached encounter (optional — billing outside encounter allowed). */
  encounterId?: string
  /** Readable invoice number, allocated at issuance (transactional counter scoped site+year). */
  readableId: string
  /** The facility's currency at issuance (ISO 4217). */
  currency: string
  status: InvoiceStatus
  lines: InvoiceLine[]
  /** FROZEN snapshot of patient coverage at issuance (may be absent). */
  coverageSnapshot?: PatientCoverage
  issuedAt: string // ISO — issuance date (= createdAt in practice)
  voidedAt?: string
  voidReason?: string
  notes?: string
  /**
   * Prescription-linked stock movements billed by this invoice (batch cash desk). Movements stay
   * append-only — the link is stored here, not patched onto `StockMovement` after the fact.
   * Movements billed at dispense time may still carry `invoiceId` directly on creation.
   */
  sourceMovementIds?: string[]
}

/**
 * Payment method — adapted to constrained-environment billing: cash first, mobile money (Orange
 * Money, Wave, Moov…), insurer third-party, waiver. No bank card by default.
 */
export type PaymentMethod =
  | 'cash' // cash
  | 'mobile-money' // Orange Money, Wave, Moov Money…
  | 'card' // bank card (rare, but possible)
  | 'bank-transfer' // wire transfer
  | 'insurance-tp' // third-party: insurer share paid DIRECTLY
  | 'waiver' // waiver / coverage (program, indigence) — balance without real collection

/** Cash register movement direction: collection (`in`) or error reversal (`reversal`). */
export type PaymentDirection = 'in' | 'reversal'

/**
 * PAYMENT — APPEND-ONLY cash register (immutable accounting fact, like Observation). Error corrected by
 * REVERSAL (`direction: 'reversal'`, `reversalOf`), never by edit or delete. `amountXof` is STRICTLY
 * POSITIVE INTEGER, in smallest units; balance effect is `+amount` (in) or `−amount` (reversal).
 */
export interface Payment extends SyncMeta {
  kind: 'Payment'
  invoiceId: string
  /** Denormalized → cash register by patient without join. */
  patientId: string
  method: PaymentMethod
  direction: PaymentDirection
  amountXof: number // integer > 0
  receivedAt: string // ISO — collection time
  /** Mobile money transaction ref / external receipt no. / insurer coverage no. */
  reference?: string
  /**
   * The mobile money operator the money came through, for a `mobile-money` payment: an id of
   * `MOBILE_MONEY_OPERATORS` (`domain/billing.ts`) or `other`. Kept as a string on the wire so an id
   * a newer workstation adds still reads back. Absent on payments recorded before it existed.
   */
  mobileMoneyOperator?: string
  /**
   * The organisation that owes an `insurance-tp` settlement (insurer, mutual, programme), as the
   * cashier confirmed it — prefilled from the patient's coverage. The claims are grouped by it.
   * Absent on settlements recorded before it existed: they fall back to the invoice's coverage.
   */
  insurer?: string
  /** Reversed payment (set for `direction: 'reversal'`). */
  reversalOf?: string
  notes?: string
  /**
   * Name of the person who took the payment, frozen when it was recorded, like the signatory of a
   * document: the receipt prints it without reading the account rows, which the till may not read,
   * and keeps the name the payment was taken under. Absent on payments recorded before it existed.
   */
  cashierName?: string
  /**
   * Receipt number, allocated by the workstation that took the payment, in its own series:
   * `R-<year>-<station>-<sequence>`, e.g. `R-2026-P03-000123`. Never changes once issued.
   */
  receiptNo: string
}

/**
 * One payment-method line on a daily cash closing: the journal's expected net for the
 * workstation's day, and what the cashier counted. Both are INTEGERS in smallest units; the expected amount is
 * frozen at close so a later payment does not rewrite the closed day.
 */
export interface CashClosingCount {
  method: PaymentMethod
  /** Net from the payment journal at close (collections − reversals). May be negative. */
  expectedXof: number
  /** Amount the cashier counted or confirmed (INTEGER ≥ 0). */
  countedXof: number
}

/**
 * Daily cash closing for one workstation. Append-only: one row per station series + calendar day;
 * a correction is a product decision left open, not an edit. Amounts and the variance reason live
 * in the sealed envelope; the day and series stay clear so the list of closings is readable
 * without decrypting.
 */
export interface CashClosing extends SyncMeta {
  kind: 'CashClosing'
  /** Calendar day closed on the workstation, `YYYY-MM-DD`. */
  businessDate: string
  /** Receipt series of the workstation that closed (`P03` / `X0F3C`) — clear key. */
  stationSeries: string
  /** Instant the closing was recorded. */
  closedAt: string
  counts: CashClosingCount[]
  /** Required when any method has `countedXof ≠ expectedXof`. */
  varianceReason?: string
  notes?: string
}
