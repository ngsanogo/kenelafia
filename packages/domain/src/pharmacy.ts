import type { StockItem, StockMovement } from './entities'
import { compareText } from './compareText'

/**
 * PURE stock functions (SSOT, no I/O). Alerts (low stock / expiry) are comparisons of entered data —
 * not clinical content (§7). Dates in `YYYY-MM-DD` format.
 */

/** Adds `days` days to a `YYYY-MM-DD` date (UTC, deterministic — safe for tests). */
function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Low stock: a threshold is defined AND current stock is at or below that threshold. */
export function isLowStock(item: Pick<StockItem, 'quantityOnHand' | 'reorderThreshold'>): boolean {
  return item.reorderThreshold != null && item.quantityOnHand <= item.reorderThreshold
}

/** Already expired: expiry date is before `todayIso`. */
export function isExpired(item: Pick<StockItem, 'expiryDate'>, todayIso: string): boolean {
  return item.expiryDate != null && item.expiryDate < todayIso
}

/** Expiring SOON (or past): within the next `withinDays` days. */
export function isExpiringSoon(
  item: Pick<StockItem, 'expiryDate'>,
  todayIso: string,
  withinDays = 60,
): boolean {
  return item.expiryDate != null && item.expiryDate <= addDaysIso(todayIso, withinDays)
}

// ─────────────────────────────────────────────────────────────────────────────
// Batch / lot management — DERIVED from the movement journal, never a second counter.
// ─────────────────────────────────────────────────────────────────────────────

/** A derived view of one lot's current on-hand, reconstructed from the movement journal. */
export interface StockBatchView {
  batchNumber: string
  expiryDate?: string
  quantityOnHand: number
}

/** Sentinel batch for movements with no declared lot (legacy entries, lot-less adjustments). */
export const UNSPECIFIED_BATCH = '—'

type BatchMovement = Pick<StockMovement, 'batchNumber' | 'expiryDate' | 'delta'>

/** FEFO ordering: a dated lot before an undated one; earlier expiry first; batchNumber breaks ties. */
function compareByExpiry(a: StockBatchView, b: StockBatchView): number {
  if (a.expiryDate == null && b.expiryDate == null) return a.batchNumber.localeCompare(b.batchNumber)
  if (a.expiryDate == null) return 1
  if (b.expiryDate == null) return -1
  if (a.expiryDate !== b.expiryDate) return a.expiryDate < b.expiryDate ? -1 : 1
  return a.batchNumber.localeCompare(b.batchNumber)
}

/**
 * Per-lot on-hand DERIVED from an item's movement journal (SSOT). Only lots with a POSITIVE balance
 * (a fully dispensed lot has left the shelf), in FEFO order. Deterministic.
 */
export function deriveBatches(movements: readonly BatchMovement[]): StockBatchView[] {
  const byBatch = new Map<string, StockBatchView>()
  for (const m of movements) {
    const key = m.batchNumber && m.batchNumber.trim() !== '' ? m.batchNumber : UNSPECIFIED_BATCH
    const cur = byBatch.get(key) ?? { batchNumber: key, quantityOnHand: 0 }
    cur.quantityOnHand += m.delta
    // Expiry is declared on the inbound movement; keep the first non-empty one seen for the lot.
    if (cur.expiryDate == null && m.expiryDate != null) cur.expiryDate = m.expiryDate
    byBatch.set(key, cur)
  }
  return [...byBatch.values()].filter((b) => b.quantityOnHand > 0).sort(compareByExpiry)
}

/** One allocation from a lot in a FEFO plan. */
export interface FefoDraw {
  batchNumber: string
  expiryDate?: string
  take: number
}

/**
 * FEFO allocation of `qty` across NON-EXPIRED lots, earliest expiry first. Expired lots are
 * skipped — they must never be dispensed. Returns `null` when the non-expired on-hand is short of
 * `qty`; the caller then decides between insufficient-stock and expired-stock. Assumes `qty > 0`.
 */
export function planFefo(
  batches: readonly StockBatchView[],
  qty: number,
  todayIso: string,
): FefoDraw[] | null {
  const draws: FefoDraw[] = []
  let remaining = qty
  for (const b of [...batches].sort(compareByExpiry)) {
    if (remaining <= 0) break
    if (isExpired(b, todayIso)) continue
    const take = Math.min(remaining, b.quantityOnHand)
    if (take <= 0) continue
    draws.push({ batchNumber: b.batchNumber, expiryDate: b.expiryDate, take })
    remaining -= take
  }
  return remaining <= 0 ? draws : null
}

/** Earliest expiry among in-stock lots — the item-level "expires on" badge. */
export function nextExpiry(batches: readonly StockBatchView[]): string | undefined {
  return batches
    .map((b) => b.expiryDate)
    .filter((d): d is string => d != null)
    .sort(compareText)[0]
}

/** Collapses whitespace and lowercases — for matching a prescription line to a stock label, not for display. */
export function normalizeStockLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Picks the stock item whose label matches the medication line (case- and space-insensitive). The
 * pharmacist still confirms before dispensing — this only pre-selects the dropdown.
 */
export function pickStockItemIdForMedicationLabel(
  medicationLabel: string,
  items: readonly Pick<StockItem, 'id' | 'label'>[],
): string | undefined {
  const needle = normalizeStockLabel(medicationLabel)
  if (needle === '') return undefined
  const exact = items.filter((it) => normalizeStockLabel(it.label) === needle)
  if (exact.length === 1) return exact[0].id
  return undefined
}

export interface StockShelfAlertCounts {
  low: number
  /** In-stock lots past expiry (write-off needed before dispensing). */
  expired: number
  /** In-stock lots still valid but within the expiry window — excludes {@link expired}. */
  expiringSoon: number
}

/** One shelf row for alert aggregation (item on-hand + derived lots). */
export interface StockShelfAlertRow {
  item: Pick<StockItem, 'quantityOnHand' | 'reorderThreshold'>
  batches: readonly StockBatchView[]
}

/**
 * Counts shelf items that need attention: low stock, expired lots, or lots expiring within
 * `withinDays`. An item with both expired and soon lots counts once in each bucket.
 */
export type FefoDispensePreview =
  { kind: 'plan'; draws: FefoDraw[] } | { kind: 'insufficient' } | { kind: 'expiredBlocked' }

/**
 * What a manual or modal dispense of `qty` would draw under FEFO — same rules as `dispenseStock`.
 * Returns `null` when `qty` is not a positive integer.
 */
export function fefoDispensePreview(
  batches: readonly StockBatchView[],
  totalOnHand: number,
  qty: number,
  todayIso: string,
): FefoDispensePreview | null {
  const q = Math.trunc(qty)
  if (!Number.isFinite(qty) || q <= 0) return null
  const plan = planFefo(batches, q, todayIso)
  if (plan != null) return { kind: 'plan', draws: plan }
  const nonExpired = batches
    .filter((b) => !isExpired(b, todayIso))
    .reduce((s, b) => s + b.quantityOnHand, 0)
  if (totalOnHand >= q && nonExpired < q) return { kind: 'expiredBlocked' }
  return { kind: 'insufficient' }
}

export function summarizeShelfAlerts(
  rows: readonly StockShelfAlertRow[],
  todayIso: string,
  withinDays = 60,
): StockShelfAlertCounts {
  let low = 0
  let expired = 0
  let expiringSoon = 0
  for (const { item, batches } of rows) {
    if (isLowStock(item)) low++
    let hasExpired = false
    let hasExpiring = false
    for (const b of batches) {
      if (b.quantityOnHand <= 0) continue
      if (isExpired(b, todayIso)) hasExpired = true
      else if (isExpiringSoon(b, todayIso, withinDays)) hasExpiring = true
    }
    if (hasExpired) expired++
    if (hasExpiring) expiringSoon++
  }
  return { low, expired, expiringSoon }
}
