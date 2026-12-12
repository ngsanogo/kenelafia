import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '../repositories'
import type { WriteContext } from '../repository'
import type { Invoice, InvoiceLine, PatientCoverage } from '@kenelafia/domain/entities'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { BillingError, EntityNotFoundError } from '@kenelafia/domain/errors'
import { isValidAmount, isValidQuantity } from '@kenelafia/domain/billing'
import { nowIso } from '@/core/clock'
import { facilityCurrency } from '@/repo/siteSettings'
import { emitCashQueueChanged } from './events'
import { activePayments } from './reads'

// ── Invoices ─────────────────────────────────────────────────────────────────

export interface CreateInvoiceInput {
  patientId: string
  encounterId?: string
  lines: InvoiceLine[]
  /** Patient coverage snapshot to freeze (typically `patient.coverage`). */
  coverage?: PatientCoverage
  notes?: string
  /** Dispense movements linked to the billed prescription (grouped checkout). */
  sourceMovementIds?: string[]
}

/** Validates an invoice line (non-empty label, integer price ≥ 0, integer quantity ≥ 1). */
function assertValidLine(line: InvoiceLine): void {
  if (!line.label.trim()) {
    throw new BillingError('invalid-line', 'Invoice line without label.')
  }
  if (!isValidAmount(line.unitPriceXof)) {
    throw new BillingError('invalid-amount', `Invalid line price: ${line.unitPriceXof}.`)
  }
  if (!isValidQuantity(line.quantity)) {
    throw new BillingError('invalid-line', `Invalid line quantity: ${line.quantity}.`)
  }
}

/**
 * ISSUES an invoice for a patient (creation = issuance; no persisted draft). Freezes lines and a
 * coverage SNAPSHOT. RBAC `billing:manage`. Refuses an invoice without a valid line.
 */
export async function createInvoice(
  db: KenelafiaDB,
  repos: Repositories,
  input: CreateInvoiceInput,
  ctx: WriteContext,
): Promise<Invoice> {
  assertPermissionForContext(ctx, 'billing:manage')
  if (input.lines.length === 0) {
    throw new BillingError('empty-invoice', 'An invoice must have at least one line.')
  }
  for (const line of input.lines) assertValidLine(line)

  const issuedAt = nowIso()
  // Frozen snapshot: never tied back to the tariff catalog.
  const lines: InvoiceLine[] = input.lines.map((l) => ({
    ...(l.tariffCode ? { tariffCode: l.tariffCode } : {}),
    label: l.label.trim(),
    category: l.category,
    unitPriceXof: l.unitPriceXof,
    quantity: l.quantity,
  }))

  const invoice = await repos.invoices.create(
    {
      patientId: input.patientId,
      ...(input.encounterId ? { encounterId: input.encounterId } : {}),
      currency: await facilityCurrency(db),
      status: 'issued',
      lines,
      ...(input.coverage ? { coverageSnapshot: input.coverage } : {}),
      issuedAt,
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
      ...(input.sourceMovementIds?.length ? { sourceMovementIds: [...input.sourceMovementIds] } : {}),
    },
    ctx,
  )
  emitCashQueueChanged()
  return invoice
}

/**
 * VOIDS an invoice (`void` status, KEPT for audit). Refuses if NON-reversed payments remain: reverse
 * collections first (no void that "erases" cash). RBAC `billing:manage`.
 */
export async function voidInvoice(
  db: KenelafiaDB,
  repos: Repositories,
  invoiceId: string,
  reason: string,
  ctx: WriteContext,
): Promise<Invoice> {
  assertPermissionForContext(ctx, 'billing:manage')
  const invoice = await repos.invoices.get(invoiceId)
  if (!invoice) throw new EntityNotFoundError('Invoice', invoiceId)
  const active = await activePayments(repos, db, invoiceId)
  if (active.length > 0) {
    throw new BillingError('invoice-has-payments', 'Cannot void: reverse this invoice’s payments first.')
  }
  const voided = await repos.invoices.update(
    invoiceId,
    { status: 'void', voidedAt: nowIso(), voidReason: reason.trim() || 'Voided' },
    ctx,
  )
  emitCashQueueChanged()
  return voided
}
