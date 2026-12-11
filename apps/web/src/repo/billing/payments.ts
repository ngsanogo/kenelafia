import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '../repositories'
import type { WriteContext } from '../repository'
import type { Payment, PaymentMethod } from '@kenelafia/domain/entities'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { BillingError, EntityNotFoundError } from '@kenelafia/domain/errors'
import {
  invoiceBalanceXof,
  isValidXofAmount,
  paymentMethodRequiresReference,
} from '@kenelafia/domain/billing'
import { nowIso } from '@/core/clock'
import { emitCashQueueChanged } from './events'
import { getInvoiceWithPayments, listInvoicePayments } from './reads'

// ── Cash register (payments) ───────────────────────────────────────────────────────

export interface RecordPaymentInput {
  invoiceId: string
  method: PaymentMethod
  amountXof: number
  reference?: string
  /** Mobile money only: the operator id (`MOBILE_MONEY_OPERATORS` or `other`). */
  mobileMoneyOperator?: string
  /** Third-party (`insurance-tp`) only: the organisation that owes the share. */
  insurer?: string
  notes?: string
  /**
   * Without this flag, a payment above the balance is refused — it would otherwise leave a
   * negative balance the cashier cannot undo (only an administrator reverses).
   */
  allowOverpayment?: boolean
}

/** The signed-in person's name, frozen on the journal row they write (see `Payment.cashierName`). */
function cashierNameOf(ctx: WriteContext): Pick<Payment, 'cashierName'> {
  const name = ctx.userName?.trim()
  return name ? { cashierName: name } : {}
}

/**
 * Records a PAYMENT on an invoice (append-only register). RBAC `billing:manage`. Refuses non-integer
 * amount / ≤ 0, a void invoice, and an amount above the balance unless the overpayment was chosen.
 * `patientId` is denormalized from the invoice.
 */
export async function recordPayment(
  db: KenelafiaDB,
  repos: Repositories,
  input: RecordPaymentInput,
  ctx: WriteContext,
): Promise<Payment> {
  assertPermissionForContext(ctx, 'billing:manage')
  if (!isValidXofAmount(input.amountXof) || input.amountXof <= 0) {
    throw new BillingError('invalid-amount', `Invalid payment amount: ${input.amountXof}.`)
  }
  if (paymentMethodRequiresReference(input.method) && !input.reference?.trim()) {
    throw new BillingError(
      'missing-reference',
      'Transaction reference required for this payment method.',
    )
  }
  const invoice = await repos.invoices.get(input.invoiceId)
  if (!invoice) throw new EntityNotFoundError('Invoice', input.invoiceId)
  if (invoice.status === 'void') {
    throw new BillingError('invoice-void', 'Void invoice: no payment possible.')
  }
  if (!input.allowOverpayment) {
    const balance = invoiceBalanceXof(invoice.lines, await listInvoicePayments(db, repos, invoice.id))
    if (input.amountXof > balance) {
      throw new BillingError(
        'overpayment',
        `Payment of ${input.amountXof} above the balance of ${balance}, not chosen as an overpayment.`,
      )
    }
  }
  const payment = await repos.payments.create(
    {
      invoiceId: invoice.id,
      patientId: invoice.patientId,
      method: input.method,
      direction: 'in',
      amountXof: input.amountXof,
      receivedAt: nowIso(),
      ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
      ...(input.method === 'mobile-money' && input.mobileMoneyOperator?.trim()
        ? { mobileMoneyOperator: input.mobileMoneyOperator.trim() }
        : {}),
      ...(input.method === 'insurance-tp' && input.insurer?.trim()
        ? { insurer: input.insurer.trim() }
        : {}),
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
      ...cashierNameOf(ctx),
    },
    ctx,
  )
  emitCashQueueChanged()
  return payment
}

/**
 * REVERSES a payment (cash error): creates a `reversal` payment of the same amount. Refuses to
 * reverse a reversal, or an already reversed payment. RBAC `billing:reverse` (administrator only;
 * `billing:manage` is not enough). A blank reason is refused — the cancelled
 * receipt stays visible with the motif that justified the reversal.
 */
export async function reversePayment(
  db: KenelafiaDB,
  repos: Repositories,
  paymentId: string,
  reason: string,
  ctx: WriteContext,
): Promise<Payment> {
  assertPermissionForContext(ctx, 'billing:reverse')
  const trimmed = reason.trim()
  if (!trimmed) {
    throw new BillingError('missing-reversal-reason', 'A payment reversal requires a reason (CAI-06).')
  }
  const original = await repos.payments.get(paymentId)
  if (!original) throw new EntityNotFoundError('Payment', paymentId)
  if (original.direction === 'reversal') {
    throw new BillingError('not-reversible', 'A reversal cannot be reversed.')
  }
  const existing = await db.payments.where('[del+invoiceId]').equals([0, original.invoiceId]).toArray()
  if (existing.some((p) => p.direction === 'reversal' && p.reversalOf === paymentId)) {
    throw new BillingError('already-reversed', 'This payment has already been reversed.')
  }
  const reversal = await repos.payments.create(
    {
      invoiceId: original.invoiceId,
      patientId: original.patientId,
      method: original.method,
      // The reversal lands where the original did: the same operator, the same insurer's claims.
      ...(original.mobileMoneyOperator ? { mobileMoneyOperator: original.mobileMoneyOperator } : {}),
      ...(original.insurer ? { insurer: original.insurer } : {}),
      direction: 'reversal',
      amountXof: original.amountXof,
      receivedAt: nowIso(),
      reversalOf: paymentId,
      notes: trimmed,
      ...cashierNameOf(ctx),
    },
    ctx,
  )
  emitCashQueueChanged()
  return reversal
}

/**
 * Collects the REMAINING BALANCE of an invoice (fast cash queue). RBAC `billing:manage`.
 * Refuses a void or already paid invoice. Reference required for mobile money / third-party payer.
 */
export async function recordFullBalancePayment(
  db: KenelafiaDB,
  repos: Repositories,
  invoiceId: string,
  input: Pick<RecordPaymentInput, 'method' | 'reference'>,
  ctx: WriteContext,
): Promise<Payment> {
  assertPermissionForContext(ctx, 'billing:manage')
  const data = await getInvoiceWithPayments(db, repos, invoiceId)
  if (!data) throw new EntityNotFoundError('Invoice', invoiceId)
  if (data.invoice.status === 'void') {
    throw new BillingError('invoice-void', 'Void invoice: no payment possible.')
  }
  const balance = invoiceBalanceXof(data.invoice.lines, data.payments)
  if (balance <= 0) {
    throw new BillingError('already-paid', 'This invoice is already paid in full.')
  }
  return recordPayment(
    db,
    repos,
    { invoiceId, method: input.method, amountXof: balance, reference: input.reference },
    ctx,
  )
}

/**
 * Collects the REMAINING BALANCE of an invoice in cash (fast cash queue). RBAC `billing:manage`.
 * Refuses a void or already paid invoice.
 */
export async function recordFullCashPayment(
  db: KenelafiaDB,
  repos: Repositories,
  invoiceId: string,
  ctx: WriteContext,
): Promise<Payment> {
  return recordFullBalancePayment(db, repos, invoiceId, { method: 'cash' }, ctx)
}
