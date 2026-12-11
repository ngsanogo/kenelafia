import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type {
  MedicationForm,
  StockItem,
  StockMovement,
  StockMovementType,
} from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { localCalendarDate, nowIso, todayLocalIso } from '@/core/clock'
import {
  isExpired,
  deriveBatches,
  planFefo,
  UNSPECIFIED_BATCH,
  type StockBatchView,
} from '@kenelafia/domain/pharmacy'

/**
 * Pharmacy / stock: items plus an append-only movement journal. An outbound movement cannot drive
 * stock negative. Guarded by `pharmacy:write`.
 *
 * The journal is the only fact: on-hand quantity and the per-lot breakdown are derived from the
 * movement rows on every read, never stored. Recording a movement is then one write, so a power
 * cut either kept it or did not — no second write whose absence could leave the shelf showing a
 * number the journal contradicts.
 *
 * Deriving decrypts nothing (see `JournalEntry`). Only `recallBatch` opens movements, and only the
 * few it returns, because who received a lot is sealed.
 */

/**
 * A movement as stored on disk, narrowed to the fields every stock derivation reads. These are all
 * clearKeys of `StockMovement` (`packages/api-contract/src/sealedCleartext.ts`), so a raw Dexie row
 * is authoritative for them with no decryption needed. Sealed fields (`reason`, `prescriptionId`…)
 * are absent from a raw row; code that needs them must go through the repository.
 */
type JournalEntry = Pick<
  StockMovement,
  'id' | 'stockItemId' | 'type' | 'delta' | 'at' | 'batchNumber' | 'expiryDate' | 'patientId'
>

/** Every active movement of one item, raw. */
function itemMovementRows(db: KenelafiaDB, stockItemId: string): Promise<StockMovement[]> {
  return db.stockMovements.where('[del+stockItemId]').equals([0, stockItemId]).toArray()
}

/** On-hand for an item: the sum of its journal. */
function onHand(journal: readonly JournalEntry[]): number {
  return journal.reduce((sum, m) => sum + m.delta, 0)
}

/** One item with its derived on-hand, and the journal it was derived from. */
async function readStockItem(
  db: KenelafiaDB,
  repos: Repositories,
  stockItemId: string,
): Promise<{ item: StockItem; journal: readonly JournalEntry[] }> {
  const stored = await repos.stockItems.get(stockItemId)
  if (!stored) throw new Error('Stock item not found.')
  const journal = await itemMovementRows(db, stockItemId)
  return { item: { ...stored, quantityOnHand: onHand(journal) }, journal }
}

/** Trims a lot number and maps a blank one to `undefined` (blank ⇒ the unspecified pool, not a lot ""). */
function blankToUndefined(s: string | undefined): string | undefined {
  const t = s?.trim() ?? ''
  return t === '' ? undefined : t
}

export class InsufficientStockError extends Error {
  readonly code = 'INSUFFICIENT_STOCK'
  constructor() {
    super('Insufficient stock for this outbound movement.')
    this.name = 'InsufficientStockError'
  }
}

/** Outbound movement refused on an expired batch; a UI badge alone does not block it. */
export class ExpiredStockError extends Error {
  readonly code = 'EXPIRED_STOCK'
  constructor() {
    // English internal message; the user-facing text is localized by `code`
    // through `userFacingError` (S.errors.expiredStock).
    super('Outbound movement refused: expired batch.')
    this.name = 'ExpiredStockError'
  }
}

export interface CreateStockItemInput {
  label: string
  unit: string
  form?: MedicationForm
  quantityOnHand?: number
  reorderThreshold?: number
  expiryDate?: string
  batchNumber?: string
}

/**
 * Creates a stock item (initial quantity ≥ 0). The item is born at zero and the initial quantity
 * enters through an `in` movement like any other inbound entry, so the journal explains the stock
 * from its very first line.
 */
export async function createStockItem(
  db: KenelafiaDB,
  repos: Repositories,
  input: CreateStockItemInput,
  ctx: WriteContext,
): Promise<StockItem> {
  assertPermissionForContext(ctx, 'pharmacy:write')
  const initial = Math.max(0, Math.trunc(input.quantityOnHand ?? 0))
  // The unit is a locale-content label; the caller supplies it (the UI defaults it to
  // `S.pharmacy.itemUnitDefault`, the demo passes explicit units). The repo stores it verbatim
  // rather than injecting a French default here — keeps locale content in i18n, not code.
  const item = await repos.stockItems.create(
    {
      label: input.label.trim(),
      unit: input.unit.trim(),
      form: input.form,
      // Never read: every read derives the total from the journal.
      quantityOnHand: 0,
      reorderThreshold: input.reorderThreshold,
      expiryDate: input.expiryDate,
      batchNumber: input.batchNumber,
    },
    ctx,
  )
  if (initial === 0) return item
  // The item and its opening movement are two writes. A cut between them left an empty item on the
  // shelf; void it so creating again does not leave a ghost beside the real stock.
  try {
    const { item: stocked } = await recordStockMovement(
      db,
      repos,
      {
        stockItemId: item.id,
        type: 'in',
        delta: initial,
        reason: 'Stock initial',
        // The opening lot's expiry rides on the movement, so per-batch FEFO/expiry sees it — an
        // item-level expiry that never reaches the journal would be invisible to the batch view.
        batchNumber: blankToUndefined(input.batchNumber),
        expiryDate: input.expiryDate,
      },
      ctx,
    )
    return stocked
  } catch (err) {
    try {
      await repos.stockItems.softDelete(item.id, 'Opening movement did not finish', ctx)
    } catch {
      // Best-effort: keep the opening-movement error; a live empty item is the worse outcome.
    }
    throw err
  }
}

interface StockMovementInput {
  stockItemId: string
  type: StockMovementType
  /** Signed effect on stock (+ inbound, − outbound). */
  delta: number
  reason?: string
  patientId?: string
  prescriptionId?: string
  prescriptionLineIndex?: number
  invoiceId?: string
  at?: string
  /** Lot this movement affects. An `in` declares it with `expiryDate`; a dispense echoes the lot drawn. */
  batchNumber?: string
  expiryDate?: string
}

/**
 * Records a movement. Refuses negative stock (`InsufficientStockError`) and refuses to dispense from an
 * expired batch. Returns the item with its on-hand after the movement.
 *
 * The negative-stock guard reads the derived on-hand, never a stored counter: a stale counter must not
 * be able to refuse a legitimate dispensation or allow one the shelf cannot serve.
 */
async function recordStockMovement(
  db: KenelafiaDB,
  repos: Repositories,
  input: StockMovementInput,
  ctx: WriteContext,
): Promise<{ item: StockItem; movement: StockMovement }> {
  assertPermissionForContext(ctx, 'pharmacy:write')
  const { item } = await readStockItem(db, repos, input.stockItemId)
  const next = item.quantityOnHand + input.delta
  if (next < 0) throw new InsufficientStockError()
  const at = input.at ?? nowIso()
  // The write is the guard, not the screen's badge. `isExpired` compares calendar-date strings, so
  // this passes the local calendar day of the movement (matching the screen and the FEFO plan in
  // `dispenseStock`), never a full timestamp or the UTC day — either shifts the cutoff by up to a
  // day depending on timezone (pinned per timezone in pharmacy.test.ts).
  // ⚠️ Pharmacy rule pending clinician validation: until when a batch may be dispensed is read here
  // as "through the end of the printed day, local time" — to be confirmed by a pharmacist.
  //
  // Checks the lot this movement draws from when known (`input.expiryDate`); FEFO never routes here
  // on an expired lot. Falls back to the item-level expiry for lot-less callers.
  const expiryToCheck = input.expiryDate != null ? { expiryDate: input.expiryDate } : item
  if (input.delta < 0 && isExpired(expiryToCheck, localCalendarDate(at))) {
    throw new ExpiredStockError()
  }

  const movement = await repos.stockMovements.create(
    {
      stockItemId: input.stockItemId,
      type: input.type,
      delta: input.delta,
      at,
      reason: input.reason,
      patientId: input.patientId,
      prescriptionId: input.prescriptionId,
      prescriptionLineIndex: input.prescriptionLineIndex,
      invoiceId: input.invoiceId,
      batchNumber: input.batchNumber,
      expiryDate: input.expiryDate,
    },
    ctx,
  )
  // The movement IS the new stock: nothing else is written.
  return { item: { ...item, quantityOnHand: next }, movement }
}

export interface ReceiveStockOptions {
  /** The lot received. Blank ⇒ the unspecified pool. */
  batchNumber?: string
  /** The lot's expiry (YYYY-MM-DD). */
  expiryDate?: string
  reason?: string
}

/** Stock inbound (replenishment) into a lot: `delta = +qty`, recording the batch and expiry. */
export async function receiveStock(
  db: KenelafiaDB,
  repos: Repositories,
  stockItemId: string,
  qty: number,
  ctx: WriteContext,
  opts: ReceiveStockOptions = {},
): Promise<{ item: StockItem; movement: StockMovement }> {
  return recordStockMovement(
    db,
    repos,
    {
      stockItemId,
      type: 'in',
      delta: Math.abs(Math.trunc(qty)),
      reason: opts.reason,
      batchNumber: blankToUndefined(opts.batchNumber),
      expiryDate: opts.expiryDate,
    },
    ctx,
  )
}

/**
 * Outbound / dispense with FEFO: draws `qty` from the non-expired lots, earliest expiry first,
 * splitting across lots when one is short — one movement per lot drawn. `patientId` ⇒ `dispense` type.
 *
 * Refuses with `InsufficientStockError` (not enough total) or `ExpiredStockError` (enough total,
 * but the non-expired lots are short).
 */
export async function dispenseStock(
  db: KenelafiaDB,
  repos: Repositories,
  stockItemId: string,
  qty: number,
  ctx: WriteContext,
  opts: {
    patientId?: string
    reason?: string
    prescriptionId?: string
    prescriptionLineIndex?: number
  } = {},
): Promise<{ item: StockItem; movements: StockMovement[] }> {
  assertPermissionForContext(ctx, 'pharmacy:write')
  const q = Math.abs(Math.trunc(qty))
  const { item, journal } = await readStockItem(db, repos, stockItemId)
  const today = todayLocalIso()
  const batches = deriveBatches(journal)
  const plan = planFefo(batches, q, today)
  if (plan == null) {
    // Enough total on hand but the non-expired lots fall short ⇒ the shortfall is expired stock;
    // otherwise it is simply insufficient.
    const nonExpired = batches
      .filter((b) => !isExpired(b, today))
      .reduce((s, b) => s + b.quantityOnHand, 0)
    if (item.quantityOnHand >= q && nonExpired < q) throw new ExpiredStockError()
    throw new InsufficientStockError()
  }
  const type: StockMovementType = opts.patientId ? 'dispense' : 'out'
  const movements: StockMovement[] = []
  let last = item
  for (const draw of plan) {
    const { item: updated, movement } = await recordStockMovement(
      db,
      repos,
      {
        stockItemId,
        type,
        delta: -draw.take,
        patientId: opts.patientId,
        reason: opts.reason,
        prescriptionId: opts.prescriptionId,
        prescriptionLineIndex: opts.prescriptionLineIndex,
        // The unspecified pool is stored as "no lot", not as the display sentinel.
        batchNumber: draw.batchNumber === UNSPECIFIED_BATCH ? undefined : draw.batchNumber,
        expiryDate: draw.expiryDate,
      },
      ctx,
    )
    last = updated
    movements.push(movement)
  }
  return { item: last, movements }
}

/**
 * Most recent first. `at` has only millisecond resolution, so two movements recorded in the same
 * millisecond would otherwise come back in random id order; the zero-padded HLC breaks the tie.
 */
function newestFirst(a: StockMovement, b: StockMovement): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1
  return a.updatedAtHlc < b.updatedAtHlc ? 1 : a.updatedAtHlc > b.updatedAtHlc ? -1 : 0
}

/** One recipient of a recalled lot: the outbound movement that dispensed it. */
export interface BatchRecipient {
  movementId: string
  at: string
  quantity: number
  patientId?: string
  prescriptionId?: string
}

/**
 * Lot recall: every outbound movement that dispensed the given lot of an item, most recent first —
 * who received it and when, so a manufacturer recall can be traced.
 *
 * Filters before hydrating: `delta` and `batchNumber` are clearKeys, so the lot's outbound
 * movements are selected on raw rows, and only those are opened — `prescriptionId` is sealed.
 */
export async function recallBatch(
  db: KenelafiaDB,
  repos: Repositories,
  stockItemId: string,
  batchNumber: string,
): Promise<BatchRecipient[]> {
  const target = batchNumber.trim()
  const rows = await itemMovementRows(db, stockItemId)
  const drawn = new Set(
    rows.filter((m) => m.delta < 0 && (m.batchNumber ?? '') === target).map((m) => m.id),
  )
  const moves = await repos.stockMovements.hydrateRows(rows.filter((r) => drawn.has(r.id)))
  return moves.sort(newestFirst).map((m) => ({
    movementId: m.id,
    at: m.at,
    quantity: -m.delta,
    patientId: m.patientId,
    prescriptionId: m.prescriptionId,
  }))
}

/** One shelf line: an item with its derived on-hand, and its in-stock lots in FEFO order. */
export interface StockShelfRow {
  item: StockItem
  batches: StockBatchView[]
}

/**
 * The whole shelf, sorted by label: every active item with its derived on-hand and lots.
 *
 * Two reads regardless of journal size: the items (hydrated — `form` is sealed), and one raw read
 * of every active movement, grouped by item. No movement is decrypted, so a peer's dispensation is
 * visible the moment pull has written its row.
 */
export async function listStockShelf(db: KenelafiaDB, repos: Repositories): Promise<StockShelfRow[]> {
  const [itemRows, movementRows] = await Promise.all([
    db.stockItems.where('del').equals(0).toArray(),
    db.stockMovements.where('del').equals(0).toArray(),
  ])
  const items = await repos.stockItems.hydrateRows(itemRows)
  const journalByItem = new Map<string, JournalEntry[]>()
  for (const entry of movementRows) {
    const journal = journalByItem.get(entry.stockItemId)
    if (journal) journal.push(entry)
    else journalByItem.set(entry.stockItemId, [entry])
  }
  return items
    .map((stored) => {
      const journal = journalByItem.get(stored.id) ?? []
      return {
        item: { ...stored, quantityOnHand: onHand(journal) },
        batches: deriveBatches(journal),
      }
    })
    .sort((a, b) => a.item.label.localeCompare(b.item.label, 'fr'))
}

/** All active items with their derived on-hand, sorted by label. */
export async function listStockItems(db: KenelafiaDB, repos: Repositories): Promise<StockItem[]> {
  return (await listStockShelf(db, repos)).map((row) => row.item)
}
