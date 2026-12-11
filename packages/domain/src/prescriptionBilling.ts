import type { Invoice, InvoiceLine, MedicationLine, StockMovement, Tariff } from './entities'
import { formatMedicationLabel } from './prescription'

/** Fallback tariff when a line has no catalog code or no dedicated MED-* tariff exists. */
export const GENERIC_MEDICATION_TARIFF_CODE = 'MED-GENERIC'

/** Stable tariff code for a catalog medication line (1:1 with `prescriptionCatalog` codes). */
export function medicationTariffCode(line: Pick<MedicationLine, 'code'>): string | undefined {
  const code = line.code?.trim()
  return code ? `MED-${code}` : undefined
}

/** Builds a frozen invoice line for a dispensed quantity, or undefined if no active tariff matches. */
export function buildDispenseInvoiceLine(
  line: MedicationLine,
  quantity: number,
  tariffsByCode: ReadonlyMap<string, Tariff>,
): InvoiceLine | undefined {
  const qty = Math.trunc(quantity)
  if (!Number.isFinite(qty) || qty <= 0) return undefined

  const dedicated = medicationTariffCode(line)
  const tariff =
    (dedicated ? tariffsByCode.get(dedicated) : undefined) ??
    tariffsByCode.get(GENERIC_MEDICATION_TARIFF_CODE)
  if (!tariff?.active) return undefined

  const useGenericLabel = tariff.code === GENERIC_MEDICATION_TARIFF_CODE && !dedicated
  return {
    tariffCode: tariff.code,
    label: useGenericLabel ? formatMedicationLabel(line) : tariff.label,
    category: 'medication',
    unitPriceXof: tariff.priceXof,
    quantity: qty,
  }
}

/** Movement ids already linked to an invoice (inline at dispense or batch on `Invoice.sourceMovementIds`). */
export function billedDispenseMovementIds(invoices: readonly Invoice[]): Set<string> {
  const ids = new Set<string>()
  for (const inv of invoices) {
    if (inv.status === 'void') continue
    for (const id of inv.sourceMovementIds ?? []) ids.add(id)
  }
  return ids
}

/** Is a prescription-linked dispense movement still waiting for billing? */
export function isUnbilledDispenseMovement(
  movement: Pick<StockMovement, 'type' | 'prescriptionId' | 'invoiceId' | 'id'>,
  billedFromInvoices: ReadonlySet<string>,
): boolean {
  if (movement.type !== 'dispense' || !movement.prescriptionId) return false
  if (movement.invoiceId) return false
  return !billedFromInvoices.has(movement.id)
}
