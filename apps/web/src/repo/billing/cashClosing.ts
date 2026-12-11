import type { KenelafiaDB } from '@/repo/db/schema'
import { stationSeries, type Repositories } from '../repositories'
import type { WriteContext } from '../repository'
import type { CashClosing, CashClosingCount, Payment, PaymentMethod } from '@kenelafia/domain/entities'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { BillingError } from '@kenelafia/domain/errors'
import {
  calendarDayLocal,
  cashClosingHasVariance,
  expectedCashClosingCounts,
  isValidXofAmount,
  paymentsForClosing,
  uncollectedDayTotals,
} from '@kenelafia/domain/billing'
import { SINGLETON, type DeviceSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { hydratePayments } from './hydrate'

// ── Daily cash closing ──────────────────────────────────────────────

export interface CashClosingDraft {
  businessDate: string
  stationSeries: string
  /** Payments that belong to this workstation's day (hydrated). */
  payments: Payment[]
  /** Prefill lines, for the methods the desk collects: counted = expected (cashier confirms or edits). */
  counts: CashClosingCount[]
  /** Recorded but not collected (insurers' shares, waivers) — shown, never counted. */
  uncollected: { method: PaymentMethod; amountXof: number }[]
  /** Existing closing for this series+day, if any. */
  existing: CashClosing | null
}

/**
 * Builds the closing draft for this workstation's calendar day: journal expected totals, prefilled
 * counted amounts, and whether the day is already closed. RBAC is not required to *preview*;
 * closing writes still need `billing:manage`.
 */
/**
 * Whether this workstation already recorded a cash closing for the calendar day. Payments after
 * close remain valid but belong to the next closing — the till should say so before collecting.
 */
export async function isWorkstationCashDayClosed(
  db: KenelafiaDB,
  repos: Repositories,
  businessDate: string = calendarDayLocal(nowIso()),
): Promise<boolean> {
  const device = (await db.singletons.get(SINGLETON.device)) as DeviceSingleton | undefined
  const series = stationSeries(device)
  const existingRows = await db.cashClosings
    .where('[del+stationSeries+businessDate]')
    .equals([0, series, businessDate])
    .toArray()
  const existingHydrated = await repos.cashClosings.hydrateRows(existingRows)
  return existingHydrated.some((c): c is CashClosing => c != null)
}

export async function prepareCashClosing(
  db: KenelafiaDB,
  repos: Repositories,
  businessDate: string = calendarDayLocal(nowIso()),
): Promise<CashClosingDraft> {
  const device = (await db.singletons.get(SINGLETON.device)) as DeviceSingleton | undefined
  const series = stationSeries(device)

  const existingRows = await db.cashClosings
    .where('[del+stationSeries+businessDate]')
    .equals([0, series, businessDate])
    .toArray()
  const existingHydrated = await repos.cashClosings.hydrateRows(existingRows)
  const existing = existingHydrated.find((c): c is CashClosing => c != null) ?? null

  // Payments the closing counts: the day's, and those taken after an earlier day was closed that no
  // closing counted yet. Filtered after hydrate — `receivedAt` and the receipt number are clear.
  const rows = await db.payments.where('del').equals(0).toArray()
  const all = await hydratePayments(repos, rows)
  const seriesClosingRows = await db.cashClosings
    .where('[del+stationSeries+businessDate]')
    .between([0, series, ''], [0, series, '\uffff'])
    .toArray()
  const seriesClosings = (await repos.cashClosings.hydrateRows(seriesClosingRows)).filter(
    (c): c is CashClosing => c != null,
  )
  const payments = paymentsForClosing(all, seriesClosings, { businessDate, stationSeries: series })
  return {
    businessDate,
    stationSeries: series,
    payments,
    counts: expectedCashClosingCounts(payments),
    uncollected: uncollectedDayTotals(payments),
    existing,
  }
}

export interface CloseCashInput {
  businessDate?: string
  counts: CashClosingCount[]
  varianceReason?: string
  notes?: string
}

/**
 * Records the daily cash closing for this workstation. Refuses a second closing for the same
 * series+day, a non-integer / negative counted amount, and a variance without a reason.
 */
export async function closeCashDay(
  db: KenelafiaDB,
  repos: Repositories,
  input: CloseCashInput,
  ctx: WriteContext,
): Promise<CashClosing> {
  assertPermissionForContext(ctx, 'billing:manage')
  const draft = await prepareCashClosing(db, repos, input.businessDate)
  if (draft.existing) {
    throw new BillingError(
      'already-closed',
      `Cash day ${draft.businessDate} is already closed for series ${draft.stationSeries}.`,
    )
  }
  for (const line of input.counts) {
    if (!isValidXofAmount(line.countedXof)) {
      throw new BillingError(
        'invalid-count',
        `Invalid counted amount for ${line.method}: ${line.countedXof}.`,
      )
    }
    if (!Number.isInteger(line.expectedXof)) {
      throw new BillingError(
        'invalid-count',
        `Invalid expected amount for ${line.method}: ${line.expectedXof}.`,
      )
    }
  }
  if (cashClosingHasVariance(input.counts) && !input.varianceReason?.trim()) {
    throw new BillingError(
      'closing-variance-unjustified',
      'A variance between counted and expected amounts requires a reason.',
    )
  }
  return repos.cashClosings.create(
    {
      businessDate: draft.businessDate,
      stationSeries: draft.stationSeries,
      closedAt: nowIso(),
      counts: input.counts.map((c) => ({
        method: c.method,
        expectedXof: c.expectedXof,
        countedXof: c.countedXof,
      })),
      ...(input.varianceReason?.trim() ? { varianceReason: input.varianceReason.trim() } : {}),
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    },
    ctx,
  )
}
