import type { KenelafiaDB } from '@/repo/db/schema'
import type { ReadGuard, ReadScope } from '@/auth/readGuard'
import type { Repositories } from '../repositories'
import type { Invoice, Payment } from '@kenelafia/domain/entities'
import { invoiceLinesForVisit } from '@kenelafia/domain/encounterBilling'
import { getInvoiceWithPayments } from './reads'

// ── What the till reads of a billed visit ─────────────────────────

/**
 * The cashier/desk roles hold `billing:*` and `patient:read`, never `clinical:read`, yet a billed
 * invoice needs two facts from its visit: whether it is marked sensitive (so the till never shows
 * or prints a sensitive act) and who performed it (for takings attribution). This system scope
 * opens the visit for exactly those two facts — the mark from the clear `sensitive` column, the
 * performer from the decrypted visit — and returns no visit content to the caller.
 */
const TILL_VISIT_SCOPE = {
  kind: 'system',
  reason: 'cash desk: the sensitive mark and the clinician of a billed visit, never its content',
  permits: ['clinical:read'],
} as const satisfies ReadScope

/** Runs a read of billed visits under {@link TILL_VISIT_SCOPE}; a guard-less test bench reads directly. */
export function readBilledVisits<T>(
  readGuard: ReadGuard | undefined,
  read: () => Promise<T>,
): Promise<T> {
  return readGuard ? readGuard.runAsSystem(TILL_VISIT_SCOPE, read) : read()
}

/**
 * An invoice as the till shows and prints it: its payments, and its lines neutralised when the
 * visit it bills is sensitive, including a visit marked so after the invoice was issued.
 * A visit absent from this workstation leaves the lines as issued, which the issuing path already
 * neutralised when the visit was sensitive then.
 */
export async function getInvoiceForTill(
  db: KenelafiaDB,
  repos: Repositories,
  readGuard: ReadGuard | undefined,
  invoiceId: string,
): Promise<{ invoice: Invoice; payments: Payment[] } | undefined> {
  const read = await getInvoiceWithPayments(db, repos, invoiceId)
  if (!read?.invoice.encounterId) return read
  const visitId = read.invoice.encounterId
  // The raw row, not `repos.encounters.get`: `sensitive` is a clear key, kept beside
  // the envelope so a reader without the visit's content can still honour it.
  const visit = await readBilledVisits(readGuard, () => db.encounters.get(visitId))
  return {
    ...read,
    invoice: { ...read.invoice, lines: invoiceLinesForVisit(read.invoice.lines, visit?.sensitive) },
  }
}
