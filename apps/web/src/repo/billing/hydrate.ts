import type { Invoice, Payment } from '@kenelafia/domain/entities'
import type { Repositories } from '../repositories'

export async function hydratePayments(
  repos: Repositories,
  rows: readonly Payment[],
): Promise<Payment[]> {
  const full = await repos.payments.hydrateRows(rows)
  return full.filter((p): p is Payment => p != null)
}

export async function hydrateInvoices(
  repos: Repositories,
  rows: readonly Invoice[],
): Promise<Invoice[]> {
  return repos.invoices.hydrateRows(rows)
}
