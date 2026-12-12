import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type {
  Invoice,
  InvoiceLine,
  Prescription,
  StockItem,
  StockMovement,
} from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext, canWithOverrides } from '@kenelafia/api-contract'
import {
  deriveActivePrescriptionStatus,
  formatMedicationLabel,
  hasRemainingToDispense,
  prescriptionHasPendingLines,
  remainingQuantity,
  supersededPrescriptionIds,
} from '@kenelafia/domain/prescription'
import {
  buildDispenseInvoiceLine,
  isUnbilledDispenseMovement,
  billedDispenseMovementIds,
} from '@kenelafia/domain/prescriptionBilling'
import { createInvoice, listTariffs } from './billing'
import { resolveMerged } from './patients'
import { dispenseStock, InsufficientStockError } from './pharmacy'
import {
  isPrescriptionSuperseded,
  PrescriptionSealBrokenError,
  verifyPrescriptionSeal,
} from './prescriptions'

/**
 * Prescription → pharmacy → billing circuit: dispense a medication line against stock, then bring the
 * line's `dispensedQuantity` and the prescription's status up to date. Guarded by `pharmacy:write`.
 * Billing is a separate act: the cash desk gathers a patient's unbilled dispensations into one
 * invoice (`billDispenseMovements`).
 *
 * ⛔ §7 STOP POINT: no clinical validation — the pharmacist picks the stock item and quantity.
 */

export { InsufficientStockError }

class PrescriptionNotFoundError extends Error {
  readonly code = 'PRESCRIPTION_NOT_FOUND'
  constructor() {
    super('Prescription not found.')
    this.name = 'PrescriptionNotFoundError'
  }
}

export class PrescriptionNotDispensableError extends Error {
  readonly code = 'PRESCRIPTION_NOT_DISPENSABLE'
  constructor() {
    super('This prescription cannot be dispensed (cancelled or already completed).')
    this.name = 'PrescriptionNotDispensableError'
  }
}

/**
 * A later prescription revises this one (`revisePrescription`), so this one is no longer what the
 * prescriber wants the patient to take.
 *
 * A revision leaves the original `active` on purpose — the chain is read off the successor's
 * `supersedes`, never off a status flip on the old row — and the revision starts with nothing
 * dispensed. Dispensing against the original would therefore hand the patient both treatments in
 * full. The pharmacy dispenses the revision instead.
 */
export class PrescriptionSupersededError extends Error {
  readonly code = 'PRESCRIPTION_SUPERSEDED'
  constructor() {
    super('This prescription was replaced by a revision; dispense the revision instead.')
    this.name = 'PrescriptionSupersededError'
  }
}

class InvalidLineIndexError extends Error {
  readonly code = 'INVALID_LINE_INDEX'
  constructor() {
    super('Invalid prescription line index.')
    this.name = 'InvalidLineIndexError'
  }
}

class InvalidDispenseQuantityError extends Error {
  readonly code = 'INVALID_DISPENSE_QUANTITY'
  constructor() {
    super('Dispense quantity must be a positive integer.')
    this.name = 'InvalidDispenseQuantityError'
  }
}

export class OverDispenseError extends Error {
  readonly code = 'OVER_DISPENSE'
  constructor() {
    super('Dispense quantity exceeds the remaining prescribed amount.')
    this.name = 'OverDispenseError'
  }
}

export class LineFullyDispensedError extends Error {
  readonly code = 'LINE_FULLY_DISPENSED'
  constructor() {
    super('This prescription line is already fully dispensed.')
    this.name = 'LineFullyDispensedError'
  }
}

class NothingToBillError extends Error {
  readonly code = 'NOTHING_TO_BILL'
  constructor() {
    super('No billable dispense movement matched (missing tariff or already billed).')
    this.name = 'NothingToBillError'
  }
}

class DispenseBillingPatientMismatchError extends Error {
  readonly code = 'DISPENSE_BILLING_PATIENT_MISMATCH'
  constructor() {
    super('All dispense movements must belong to the same patient.')
    this.name = 'DispenseBillingPatientMismatchError'
  }
}

export interface UnbilledDispenseRow {
  movement: StockMovement
  prescription: Prescription
  line: Prescription['lines'][number]
  quantity: number
}

export interface BillDispenseMovementsInput {
  patientId: string
  movementIds: string[]
  encounterId?: string
  notes?: string
}

export interface DispensePrescriptionLineInput {
  prescriptionId: string
  lineIndex: number
  stockItemId: string
  quantity: number
}

export interface DispensePrescriptionLineResult {
  prescription: Prescription
  /** One movement per lot drawn (FEFO may split across lots). At least one. */
  movements: StockMovement[]
  item: StockItem
}

/**
 * Decrypted facts about sealed rows, remembered per envelope.
 *
 * Every seal draws a fresh random IV (`packages/core/src/keyvault.ts`), so `id + iv` names one
 * immutable plaintext — an edit, merge or void changes the IV and misses the cache, so nothing
 * needs invalidating. Kept in memory only, per Dexie table: movement ids and a boolean, never on
 * disk. A tampered ciphertext under a remembered IV still decrypts to the authentic value, never an
 * attacker-chosen one.
 */
const invoiceLinksMemo = new WeakMap<object, Map<string, readonly string[]>>()
const NO_BILLED_IDS: ReadonlySet<string> = new Set()
const movementLinkedMemo = new WeakMap<object, Map<string, boolean>>()

function memoFor<V>(store: WeakMap<object, Map<string, V>>, table: object): Map<string, V> {
  let memo = store.get(table)
  if (!memo) {
    memo = new Map()
    store.set(table, memo)
  }
  return memo
}

/** `null` for a row that is not sealed: its fields are on the row, nothing to remember. */
function envelopeKey(row: { id: string; enc?: { iv: string } | null }): string | null {
  return row.enc ? `${row.id}:${row.enc.iv}` : null
}

/**
 * Reads `project(hydrated row)` for every row, decrypting only rows whose envelope was not read
 * before. The repository call happens even when everything is remembered: it is what applies the
 * read guard (`assertReadAllowed`), and a remembered value must not become a way around it.
 */
async function projectSealed<Row extends { id: string; enc?: { iv: string } | null }, V>(
  memo: Map<string, V>,
  rows: readonly Row[],
  hydrate: (rows: Row[]) => Promise<Row[]>,
  project: (hydrated: Row) => V,
): Promise<Map<string, V>> {
  const out = new Map<string, V>()
  const misses: Row[] = []
  for (const row of rows) {
    const key = envelopeKey(row)
    if (key !== null && memo.has(key)) out.set(row.id, memo.get(key)!)
    else misses.push(row)
  }
  const hydrated = await hydrate(misses)
  for (let i = 0; i < misses.length; i++) {
    const value = project(hydrated[i])
    out.set(misses[i].id, value)
    const key = envelopeKey(misses[i])
    if (key !== null) memo.set(key, value)
  }
  return out
}

/**
 * Movement ids a non-void invoice links, reading only the invoices that can link them.
 *
 * An invoice only ever links dispense movements of its own patient: `issueInvoiceForDispenseMovements`
 * refuses one whose `patientId` differs. `patientId` and `status` are clearKeys of `Invoice`, so
 * invoices of other patients, and void ones, are skipped without decrypting anything. `patientIds:
 * null` means "every patient" — the fallback when a movement's patient is not known in clear.
 */
async function billedMovementIds(
  db: KenelafiaDB,
  repos: Repositories,
  patientIds: ReadonlySet<string> | null,
): Promise<Set<string>> {
  const raw =
    patientIds === null
      ? await db.invoices.where('del').equals(0).toArray()
      : patientIds.size === 0
        ? []
        : await db.invoices
            .where('[del+patientId]')
            .anyOf([...patientIds].map((id) => [0, id]))
            .toArray()
  const links = await projectSealed(
    memoFor(invoiceLinksMemo, db.invoices),
    raw.filter((inv) => inv.status !== 'void'),
    (rows) => repos.invoices.hydrateRows(rows),
    // The domain rule decides on the hydrated invoice, so a status only the envelope knows (a row
    // older than the clearKey) still cannot count a void invoice as billing.
    (inv) => [...billedDispenseMovementIds([inv])],
  )
  return new Set([...links.values()].flat())
}

/**
 * Lists prescription-linked dispense movements not yet on any invoice, most recent first.
 *
 * A cancelled prescription keeps its own: cancelling stops what was left to hand over, and what the
 * patient already received is still owed.
 *
 * Filters on clearKeys (`type`, `patientId`, invoice `status`) before hydrating, and remembers each
 * envelope's billed/linked facts, so only genuinely unbilled movements are decrypted in full. The
 * fields that actually decide — `sourceMovementIds`, `prescriptionId`, `prescriptionLineIndex`,
 * `invoiceId` — are sealed: reading them raw would report every movement unbilled, double-charging
 * the patient, not just slowing the cash desk down.
 */
export async function listUnbilledDispenseMovements(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<UnbilledDispenseRow[]> {
  const movementRows = await db.stockMovements.where('del').equals(0).toArray()
  // `type` undefined: a row older than the clearKey — its type is only in the envelope, so it must
  // be opened rather than silently dropped from the queue.
  const dispenseRows = movementRows.filter((m) => m.type === 'dispense' || m.type === undefined)
  const patientIds = dispenseRows.every((m) => typeof m.patientId === 'string')
    ? new Set(dispenseRows.map((m) => m.patientId!))
    : null
  const billed = await billedMovementIds(db, repos, patientIds)

  const notBilled = dispenseRows.filter((m) => !billed.has(m.id))
  const linked = await projectSealed(
    memoFor(movementLinkedMemo, db.stockMovements),
    notBilled,
    (rows) => repos.stockMovements.hydrateRows(rows),
    // Independent of `billed` on purpose: the remembered answer is a fact about the movement alone
    // (prescription-linked, not inline-billed); the invoice side is re-derived on every load.
    (m) => isUnbilledDispenseMovement(m, NO_BILLED_IDS),
  )
  const pendingRows = notBilled.filter((m) => linked.get(m.id) === true)
  const pending = (await repos.stockMovements.hydrateRows(pendingRows)).sort((a, b) =>
    a.at < b.at ? 1 : a.at > b.at ? -1 : 0,
  )

  const rows: UnbilledDispenseRow[] = []
  for (const movement of pending) {
    const rx = await repos.prescriptions.get(movement.prescriptionId!)
    if (!rx) continue
    const lineIndex = movement.prescriptionLineIndex ?? 0
    const line = rx.lines[lineIndex]
    if (!line) continue
    rows.push({ movement, prescription: rx, line, quantity: Math.abs(movement.delta) })
  }
  return rows
}

/**
 * Issue one invoice for several dispense movements (cash desk batch). Movements stay append-only —
 * linkage is stored on `Invoice.sourceMovementIds`.
 */
async function issueInvoiceForDispenseMovements(
  db: KenelafiaDB,
  repos: Repositories,
  input: BillDispenseMovementsInput,
  ctx: WriteContext,
  billed: ReadonlySet<string>,
): Promise<Invoice> {
  const tariffs = await listTariffs(db, repos)
  const byCode = new Map(tariffs.map((t) => [t.code, t]))

  const invoiceLines: InvoiceLine[] = []
  const linkedIds: string[] = []
  let encounterId = input.encounterId
  const patientId = input.patientId

  for (const movementId of input.movementIds) {
    const movement = await repos.stockMovements.get(movementId)
    if (!movement || !isUnbilledDispenseMovement(movement, billed)) continue
    if (movement.patientId !== patientId) throw new DispenseBillingPatientMismatchError()

    const rx = await repos.prescriptions.get(movement.prescriptionId!)
    if (!rx) continue
    const line = rx.lines[movement.prescriptionLineIndex ?? 0]
    if (!line) continue

    const invoiceLine = buildDispenseInvoiceLine(line, Math.abs(movement.delta), byCode)
    if (!invoiceLine) continue

    invoiceLines.push(invoiceLine)
    linkedIds.push(movement.id)
    if (!encounterId && rx.encounterId) encounterId = rx.encounterId
  }

  if (invoiceLines.length === 0) throw new NothingToBillError()

  const patient = await resolveMerged(repos, patientId)
  return createInvoice(
    db,
    repos,
    {
      patientId,
      encounterId,
      lines: invoiceLines,
      coverage: patient?.coverage,
      notes: input.notes,
      sourceMovementIds: linkedIds,
    },
    ctx,
  )
}

export async function billDispenseMovements(
  db: KenelafiaDB,
  repos: Repositories,
  input: BillDispenseMovementsInput,
  ctx: WriteContext,
): Promise<Invoice> {
  assertPermissionForContext(ctx, 'billing:manage')
  if (input.movementIds.length === 0) throw new NothingToBillError()

  // Only this patient's invoices can link these movements (see `billedMovementIds`).
  const billed = await billedMovementIds(db, repos, new Set([input.patientId]))
  return issueInvoiceForDispenseMovements(db, repos, input, ctx, billed)
}

/**
 * Dispense one prescription line: stock movements, then the line's counter. What is left to
 * dispense is read from both, so a line whose counter a cut left behind its movements is not
 * dispensed twice.
 */
export async function dispensePrescriptionLine(
  db: KenelafiaDB,
  repos: Repositories,
  input: DispensePrescriptionLineInput,
  ctx: WriteContext,
): Promise<DispensePrescriptionLineResult> {
  assertPermissionForContext(ctx, 'pharmacy:write')
  const qty = Math.trunc(input.quantity)
  if (!Number.isFinite(qty) || qty <= 0) throw new InvalidDispenseQuantityError()

  const rx = await repos.prescriptions.get(input.prescriptionId)
  if (!rx) throw new PrescriptionNotFoundError()
  if (rx.status === 'cancelled' || rx.status === 'completed') {
    throw new PrescriptionNotDispensableError()
  }
  if (await isPrescriptionSuperseded(db, rx.id)) throw new PrescriptionSupersededError()
  if (!(await verifyPrescriptionSeal(rx))) throw new PrescriptionSealBrokenError()

  const counted = withJournalCounts(rx, await dispensedOnJournal(db, repos, [rx]))
  const line = counted.lines[input.lineIndex]
  if (!line) throw new InvalidLineIndexError()
  if (!hasRemainingToDispense(line)) throw new LineFullyDispensedError()

  const rem = remainingQuantity(line)
  if (rem !== undefined && qty > rem) throw new OverDispenseError()

  const medLabel = formatMedicationLabel(line)
  // FEFO: draw from the earliest-expiry lots, splitting across lots when one is short. A
  // prescription dispense must decrement the same lots the batch view shows, or the two diverge.
  const { item, movements } = await dispenseStock(db, repos, input.stockItemId, qty, ctx, {
    patientId: rx.patientId,
    prescriptionId: rx.id,
    prescriptionLineIndex: input.lineIndex,
    reason: `Prescription line: ${medLabel}`,
  })

  const updatedLines = counted.lines.map((l, i) =>
    i === input.lineIndex ? { ...l, dispensedQuantity: (l.dispensedQuantity ?? 0) + qty } : l,
  )
  // The movements are the record of what left the shelf; the counter on the line only repeats them, and
  // the queue reads both. Someone who may dispense but not prescribe writes the movements alone: the
  // prescription is refused to them, here and on the server, and asking would fail a dispensation
  // that has already left the shelf.
  if (!canWithOverrides(ctx.role, ctx.permissionOverrides, 'prescription:write')) {
    return { prescription: { ...counted, lines: updatedLines }, movements, item }
  }
  const prescription = await repos.prescriptions.update(
    rx.id,
    { lines: updatedLines, status: deriveActivePrescriptionStatus(updatedLines) },
    ctx,
  )

  return { prescription, movements, item }
}

/**
 * Active prescriptions with at least one line still accepting dispensing, most recent first, each
 * line counted as the movement journal has it when the journal is ahead of the line's counter.
 *
 * A prescription a revision replaced is left out (`PrescriptionSupersededError` says why): the
 * revision is the one to dispense. The successor of any status supersedes, as in
 * `isPrescriptionSuperseded`, so cancelling the revision does not bring the original back.
 */
export async function listPrescriptionsPendingDispense(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<Prescription[]> {
  // `lines` and `status` decide everything here and both are sealed on the raw row: hydrate first,
  // then filter.
  const rows = await repos.prescriptions.listActive()
  const superseded = supersededPrescriptionIds(rows)
  const active = rows.filter((rx) => rx.status === 'active' && !superseded.has(rx.id))
  const journal = await dispensedOnJournal(db, repos, active)
  return active
    .map((rx) => withJournalCounts(rx, journal))
    .filter((rx) => prescriptionHasPendingLines(rx.lines))
    .sort((a, b) => (a.prescribedAt < b.prescribedAt ? 1 : a.prescribedAt > b.prescribedAt ? -1 : 0))
}

const journalKey = (prescriptionId: string, lineIndex: number) => `${prescriptionId}#${lineIndex}`

/**
 * What left the shelf for each line of these prescriptions, by the stock movements: the record
 * of what was dispensed. A line's `dispensedQuantity` is a counter written after them, in its own
 * transaction, and falls behind them after a cut between the two writes, or when two pharmacists
 * dispense the same line offline (the server keeps the larger of the two counters, not their sum).
 */
async function dispensedOnJournal(
  db: KenelafiaDB,
  repos: Repositories,
  prescriptions: readonly Prescription[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  if (prescriptions.length === 0) return counts
  const ids = new Set(prescriptions.map((rx) => rx.id))
  const patientIds = [...new Set(prescriptions.map((rx) => rx.patientId))]
  // `type` undefined: a row older than the clearKey, whose type is only in the envelope.
  const rows = (await db.stockMovements.where('patientId').anyOf(patientIds).toArray()).filter(
    (m) => m.del === 0 && (m.type === 'dispense' || m.type === undefined),
  )
  for (const m of await repos.stockMovements.hydrateRows(rows)) {
    if (m.type !== 'dispense' || m.delta >= 0 || !m.prescriptionId || !ids.has(m.prescriptionId)) {
      continue
    }
    const key = journalKey(m.prescriptionId, m.prescriptionLineIndex ?? 0)
    counts.set(key, (counts.get(key) ?? 0) - m.delta)
  }
  return counts
}

/** The prescription with each line's counter raised to what the journal shows, never lowered. */
function withJournalCounts(rx: Prescription, journal: ReadonlyMap<string, number>): Prescription {
  let behind = false
  const lines = rx.lines.map((line, i) => {
    const dispensed = journal.get(journalKey(rx.id, i)) ?? 0
    if (dispensed <= (line.dispensedQuantity ?? 0)) return line
    behind = true
    return { ...line, dispensedQuantity: dispensed }
  })
  return behind ? { ...rx, lines } : rx
}
