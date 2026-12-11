import type { KenelafiaDB } from '@/repo/db/schema'
import type { ReadGuard } from '@/auth/readGuard'
import type { Repositories } from '../repositories'
import type { Invoice, Payment } from '@kenelafia/domain/entities'
import { primaryPerformerId } from '@kenelafia/domain/encounterPerformer'
import { hydrateInvoices, hydratePayments } from './hydrate'
import { listPaymentsForInvoices } from './reads'
import { readBilledVisits } from './till'

/**
 * Inputs for the financial report: active payments and invoices in/around the period, plus
 * encounter→clinician for attribution. Outstanding balances are loaded separately by the panel.
 */
export async function loadFinancialReportSources(
  db: KenelafiaDB,
  repos: Repositories,
  readGuard: ReadGuard | undefined,
  periodStart: string,
  periodEnd: string,
): Promise<{
  payments: Payment[]
  invoices: Invoice[]
  encounterPractitioner: Map<string, string>
}> {
  // `receivedAt` / `issuedAt` are cleartext — filter before hydrate so a multi-year journal does
  // not decrypt every historical payment to build one month's report.
  const paymentRows = await db.payments
    .where('del')
    .equals(0)
    .filter((p) => {
      const d = p.receivedAt.slice(0, 10)
      return d >= periodStart && d <= periodEnd
    })
    .toArray()
  const payments = await hydratePayments(repos, paymentRows)

  // Invoices issued in the period (billed-by-category) plus any invoice referenced by a payment
  // in the period (clinician attribution) — one hydrate pass.
  const invoiceIds = new Set(payments.map((p) => p.invoiceId))
  const issuedRows = await db.invoices
    .where('[del+issuedAt]')
    .between([0, periodStart], [0, periodEnd + '\uffff'], true, true)
    .toArray()
  for (const row of issuedRows) invoiceIds.add(row.id)

  const invoiceRows =
    invoiceIds.size === 0
      ? []
      : await db.invoices
          .where('id')
          .anyOf([...invoiceIds])
          .toArray()
  const invoices = (await hydrateInvoices(repos, invoiceRows)).filter((i) => i != null)

  const encounterIds = [
    ...new Set(invoices.map((i) => i.encounterId).filter((id): id is string => Boolean(id))),
  ]
  const encounterPractitioner = new Map<string, string>()
  if (encounterIds.length > 0) {
    // Only the performer id leaves this block: the till may credit a clinician, not
    // read the visit.
    const performers = await readBilledVisits(readGuard, async () => {
      const encRows = await db.encounters.where('id').anyOf(encounterIds).toArray()
      const encounters = await repos.encounters.hydrateRows(encRows)
      return encounters.map((e) => [e.id, primaryPerformerId(e)] as const)
    })
    for (const [encounterId, clinicianId] of performers) {
      if (clinicianId) encounterPractitioner.set(encounterId, clinicianId)
    }
  }

  return { payments, invoices, encounterPractitioner }
}

/**
 * Inputs for coverage bordereaux: insurance-tp settlements in the period, insurance-covered
 * invoices issued in the period, and every payment on those invoices (for TP net + open balance).
 * Filters on cleartext `method` / dates before hydrate.
 */
export async function loadCoverageBordereauxSources(
  db: KenelafiaDB,
  repos: Repositories,
  periodStart: string,
  periodEnd: string,
): Promise<{
  settlements: Payment[]
  invoices: Invoice[]
  paymentsByInvoice: Map<string, Payment[]>
}> {
  const settlementRows = await db.payments
    .where('method')
    .equals('insurance-tp')
    .filter((p) => {
      if (p.del !== 0) return false
      const d = p.receivedAt.slice(0, 10)
      return d >= periodStart && d <= periodEnd
    })
    .toArray()
  const settlements = await hydratePayments(repos, settlementRows)

  const issuedRows = await db.invoices
    .where('[del+issuedAt]')
    .between([0, periodStart], [0, periodEnd + '\uffff'], true, true)
    .toArray()

  const invoiceIds = new Set<string>([
    ...settlements.map((p) => p.invoiceId),
    ...issuedRows.map((r) => r.id),
  ])

  const invoiceRows =
    invoiceIds.size === 0
      ? []
      : await db.invoices
          .where('id')
          .anyOf([...invoiceIds])
          .toArray()
  const invoices = (await hydrateInvoices(repos, invoiceRows)).filter((i) => i != null)

  // Claim lines need every payment on the period's insurance invoices; settlement attribution only
  // needs the invoice itself. Load payments for the union so one map serves both.
  const paymentsByInvoice = await listPaymentsForInvoices(
    db,
    repos,
    invoices.map((i) => i.id),
  )

  return { settlements, invoices, paymentsByInvoice }
}
