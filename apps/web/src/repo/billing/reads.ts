import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '../repositories'
import type { Invoice, Payment } from '@kenelafia/domain/entities'
import { mergedAliasIds } from '../patients'
import { hydrateInvoices, hydratePayments } from './hydrate'

// ── Reads ─────────────────────────────────────────────────────────────────

/** All (active) payments for an invoice, oldest to newest (decrypted). Uses [del+invoiceId]. */
export async function listInvoicePayments(
  db: KenelafiaDB,
  repos: Repositories,
  invoiceId: string,
): Promise<Payment[]> {
  const rows = await db.payments.where('[del+invoiceId]').equals([0, invoiceId]).toArray()
  const payments = await hydratePayments(repos, rows)
  return payments.sort((a, b) =>
    a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : 0,
  )
}

/**
 * Payments for many invoices in one IndexedDB pass (`invoiceId` anyOf), avoiding N+1 and
 * avoiding a full `listActive()` of the cash register.
 */
export async function listPaymentsForInvoices(
  db: KenelafiaDB,
  repos: Repositories,
  invoiceIds: readonly string[],
): Promise<Map<string, Payment[]>> {
  const byInvoice = new Map<string, Payment[]>()
  if (invoiceIds.length === 0) return byInvoice
  const unique = [...new Set(invoiceIds)]
  const rows = await db.payments
    .where('invoiceId')
    .anyOf(unique)
    .filter((p) => p.del === 0)
    .toArray()
  const payments = await hydratePayments(repos, rows)
  for (const p of payments) {
    const list = byInvoice.get(p.invoiceId) ?? []
    list.push(p)
    byInvoice.set(p.invoiceId, list)
  }
  for (const [id, list] of byInvoice) {
    list.sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : 0))
    byInvoice.set(id, list)
  }
  return byInvoice
}

/**
 * "Active" payments for an invoice = collections NOT reversed (net of reversals). Serves void guard:
 * an invoice is voidable iff this list is empty.
 */
export async function activePayments(
  repos: Repositories,
  db: KenelafiaDB,
  invoiceId: string,
): Promise<Payment[]> {
  const all = await listInvoicePayments(db, repos, invoiceId)
  const reversed = new Set(all.filter((p) => p.direction === 'reversal').map((p) => p.reversalOf))
  return all.filter((p) => p.direction === 'in' && !reversed.has(p.id))
}

/**
 * Patient invoices, newest to oldest. Follows MERGED records (like `listPatientAppointments`): invoices
 * issued under a record before merge remain visible on the main record.
 */
export async function listPatientInvoices(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Invoice[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  // Filters on the indexed `[del+patientId]` clear key rather than decrypting every invoice at the
  // site: this runs on every patient billing tab.
  const rowsByAlias = await Promise.all(
    aliasIds.map((id) => db.invoices.where('[del+patientId]').equals([0, id]).toArray()),
  )
  const rows = await hydrateInvoices(repos, rowsByAlias.flat())
  return rows.sort((a, b) => (a.issuedAt < b.issuedAt ? 1 : a.issuedAt > b.issuedAt ? -1 : 0))
}

/** Default window for the billing home list — keep UI truncation banner in sync. */
export const RECENT_INVOICE_LIMIT = 50

/** Recent site invoices (all patients), newest to oldest — indexed `[del+issuedAt]`. */
export async function listRecentInvoices(
  db: KenelafiaDB,
  repos: Repositories,
  limit = RECENT_INVOICE_LIMIT,
): Promise<Invoice[]> {
  const rows = await db.invoices
    .where('[del+issuedAt]')
    .between([0, ''], [0, '\uffff'], true, true)
    .reverse()
    .limit(limit)
    .toArray()
  return hydrateInvoices(repos, rows)
}

/** Loads an invoice with all its payments (detail / receipt view). */
export async function getInvoiceWithPayments(
  db: KenelafiaDB,
  repos: Repositories,
  invoiceId: string,
): Promise<{ invoice: Invoice; payments: Payment[] } | undefined> {
  const invoice = await repos.invoices.get(invoiceId)
  if (!invoice) return undefined
  return { invoice, payments: await listInvoicePayments(db, repos, invoiceId) }
}
