/**
 * Encounter consultation billing — PURE mapping (SSOT). Maps a clinical program to a tariff code and
 * builds invoice lines from the tariff grid. No I/O, no clinical logic (§7).
 */
import type { ProgramId } from './programs'
import type { InvoiceLine, Tariff } from './entities'

/**
 * Neutral line label written on invoices / receipts for a sensitive visit. French is the clinical
 * catalog language — same posture as tariff labels.
 */
export const NEUTRAL_CONSULTATION_LINE_LABEL = 'Consultation'

/** Default consultation tariff code per program (grid codes in `billingCatalog.ts`). */
const PROGRAM_CONSULT_TARIFF: Record<ProgramId, string> = {
  cpn: 'CONSULT-CPN',
  'general-medicine': 'CONSULT-GEN',
  malaria: 'CONSULT-GEN',
  vitals: 'CONSULT-GEN',
  pediatrics: 'CONSULT-GEN',
  surgery: 'CONSULT-SPEC',
}

/** Resolves the consultation tariff code for a program (fallback: general consult). */
export function consultTariffCodeForProgram(programId: ProgramId): string {
  return PROGRAM_CONSULT_TARIFF[programId] ?? 'CONSULT-GEN'
}

/** Builds a single-quantity invoice line snapshot from an active tariff row. */
export function invoiceLineFromTariff(tariff: Tariff): InvoiceLine {
  return {
    tariffCode: tariff.code,
    label: tariff.label,
    category: tariff.category,
    unitPriceXof: tariff.priceXof,
    quantity: 1,
  }
}

/**
 * The invoice lines of a visit as the till may show them. On a visit marked sensitive
 * (`Encounter.sensitive`), every line label becomes the neutral consultation wording so the till
 * paper never names the act. Prices and quantities are unchanged. An ordinary visit (mark absent
 * or `false`) leaves labels alone.
 */
export function invoiceLinesForVisit(
  lines: readonly InvoiceLine[],
  sensitive: boolean | undefined,
): InvoiceLine[] {
  if (sensitive !== true) return lines.map((l) => ({ ...l }))
  return lines.map((l) => ({ ...l, label: NEUTRAL_CONSULTATION_LINE_LABEL }))
}
