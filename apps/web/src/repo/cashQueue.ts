import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import { formatMedicationLabel } from '@kenelafia/domain/prescription'
import {
  aggregatePatientOutstandingBalances,
  facilityOutstandingTotalXof,
  invoiceGrossXof,
  type PatientOutstandingBalance,
} from '@kenelafia/domain/billing'
import { listUnbilledDispenseMovements } from './prescriptionDispensing'
import { mergedAliasIds } from './patients'
import { outstandingInvoices } from './worklist'

/**
 * Multi-patient cash desk queue — aggregates unbilled dispensations and outstanding
 * invoices per patient for the caissier worklist. The patient outstanding roll-up lives here too:
 * same sealed inputs, different cut (debts only, no dispenses).
 */

interface CashQueueUnbilledLine {
  movementId: string
  label: string
  quantity: number
  at: string
  /** The prescription was cancelled after this was handed over. */
  prescriptionCancelled?: true
}

interface CashQueueOutstandingInvoice {
  invoiceId: string
  readableId: string
  issuedAt: string
  balanceXof: number
  grossXof: number
  /** The organisation the coverage frozen on the invoice names, if any. */
  coveragePayer?: string
}

export interface CashQueuePatientRow {
  patientId: string
  unbilledLines: CashQueueUnbilledLine[]
  outstanding: CashQueueOutstandingInvoice[]
}

export interface CashQueueCounts {
  patients: number
  unbilledLines: number
  unpaidInvoices: number
}

function emptyRow(patientId: string): CashQueuePatientRow {
  return { patientId, unbilledLines: [], outstanding: [] }
}

/**
 * Builds the patient-centric cash queue (most urgent first: balance due, then unbilled count).
 *
 * `dispensing`: whether the reader holds `pharmacy:write`. Without it, reading the dispensing
 * movements throws, so a desk or cashier lacking it gets the unpaid invoices only.
 */
export async function buildCashQueue(
  db: KenelafiaDB,
  repos: Repositories,
  opts: { dispensing: boolean },
): Promise<CashQueuePatientRow[]> {
  const [unbilledRows, outstanding] = await Promise.all([
    opts.dispensing ? listUnbilledDispenseMovements(db, repos) : Promise.resolve([]),
    outstandingInvoices(db, repos),
  ])

  const byPatient = new Map<string, CashQueuePatientRow>()

  for (const row of unbilledRows) {
    const patientId = row.movement.patientId ?? row.prescription.patientId
    const entry = byPatient.get(patientId) ?? emptyRow(patientId)
    entry.unbilledLines.push({
      movementId: row.movement.id,
      label: formatMedicationLabel(row.line),
      quantity: row.quantity,
      at: row.movement.at,
      ...(row.prescription.status === 'cancelled' ? { prescriptionCancelled: true as const } : {}),
    })
    byPatient.set(patientId, entry)
  }

  for (const { invoice, balanceXof } of outstanding) {
    const entry = byPatient.get(invoice.patientId) ?? emptyRow(invoice.patientId)
    entry.outstanding.push({
      invoiceId: invoice.id,
      readableId: invoice.readableId,
      issuedAt: invoice.issuedAt,
      balanceXof,
      grossXof: invoiceGrossXof(invoice.lines),
      ...(invoice.coverageSnapshot?.payer?.trim()
        ? { coveragePayer: invoice.coverageSnapshot.payer.trim() }
        : {}),
    })
    byPatient.set(invoice.patientId, entry)
  }

  return [...byPatient.values()].sort((a, b) => {
    const balanceA = a.outstanding.reduce((sum, i) => sum + i.balanceXof, 0)
    const balanceB = b.outstanding.reduce((sum, i) => sum + i.balanceXof, 0)
    if (balanceA !== balanceB) return balanceB - balanceA
    if (a.unbilledLines.length !== b.unbilledLines.length) {
      return b.unbilledLines.length - a.unbilledLines.length
    }
    return a.patientId.localeCompare(b.patientId)
  })
}

/** Summary counters for the cash queue header badge. */
export async function cashQueueCounts(
  db: KenelafiaDB,
  repos: Repositories,
  opts: { dispensing: boolean },
): Promise<CashQueueCounts> {
  const rows = await buildCashQueue(db, repos, opts)
  return {
    patients: rows.length,
    unbilledLines: rows.reduce((sum, r) => sum + r.unbilledLines.length, 0),
    unpaidInvoices: rows.reduce((sum, r) => sum + r.outstanding.length, 0),
  }
}

/** Tab badge value: number of patients waiting at the cash desk (0 = hidden). */
export function cashQueueBadgeCount(counts: CashQueueCounts): number {
  return counts.patients
}

/** Per-patient cash desk summary for the patient dossier billing tab badge. */
export interface PatientCashQueueSummary {
  unpaidInvoices: number
  unbilledLines: number
  balanceDueXof: number
}

/**
 * Builds the cash-queue snapshot for one patient (unpaid invoices + unbilled dispensations).
 * `dispensing` as in {@link buildCashQueue}.
 */
export async function patientCashQueueSummary(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  opts: { dispensing: boolean },
): Promise<PatientCashQueueSummary> {
  const [aliasIds, unbilledRows, outstanding] = await Promise.all([
    mergedAliasIds(db, patientId),
    opts.dispensing ? listUnbilledDispenseMovements(db, repos) : Promise.resolve([]),
    outstandingInvoices(db, repos),
  ])
  const theirs = new Set(aliasIds)
  const unbilledLines = unbilledRows.filter((row) =>
    theirs.has(row.movement.patientId ?? row.prescription.patientId),
  ).length
  const patientOutstanding = outstanding.filter((o) => theirs.has(o.invoice.patientId))
  return {
    unpaidInvoices: patientOutstanding.length,
    unbilledLines,
    balanceDueXof: patientOutstanding.reduce((sum, o) => sum + o.balanceXof, 0),
  }
}

/**
 * Patient dossier billing tab badge: unpaid invoices first, else unbilled dispensations to invoice.
 * 0 = hidden.
 */
export function patientBillingTabBadgeCount(summary: PatientCashQueueSummary): number {
  if (summary.unpaidInvoices > 0) return summary.unpaidInvoices
  if (summary.unbilledLines > 0) return summary.unbilledLines
  return 0
}

/**
 * Outstanding balances by patient: every debtor at the facility, largest debt first.
 * Unlike the cash queue this cut ignores unbilled dispenses — it is the receivables register.
 */
export async function listPatientOutstandingBalances(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<PatientOutstandingBalance[]> {
  const outstanding = await outstandingInvoices(db, repos)
  return aggregatePatientOutstandingBalances(
    outstanding.map(({ invoice, balanceXof }) => ({
      patientId: invoice.patientId,
      invoiceId: invoice.id,
      readableId: invoice.readableId,
      issuedAt: invoice.issuedAt,
      balanceXof,
    })),
  )
}

export { facilityOutstandingTotalXof }
export type { PatientOutstandingBalance }
