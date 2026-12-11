import type { MedicationLine, Prescription, PrescriptionStatus } from './entities'

/**
 * PURE prescription functions (single source of truth for computation, no I/O).
 *
 * ⛔ §7 STOP POINT (MEDICAL LOGIC). This module contains NO dose computation, NO posology suggestion,
 * NO interaction/allergy rule. It only DERIVES status and validates the presence of ENTERED fields.
 * Any medication decision-support layer (weight/age dosing, interactions) must be authorized,
 * versioned, signed and validated by a health professional before it can exist (like clinical
 * thresholds). Display formatting lives in the UI (i18n) — never here.
 */

/**
 * Is a line VALID to be prescribed? Honest minimal requirement: a non-empty medication label AND a
 * non-empty posology (both ENTERED). No clinical validation is done here.
 */
export function isPrescribableLine(line: Pick<MedicationLine, 'label' | 'dosage'>): boolean {
  return line.label.trim().length > 0 && line.dosage.trim().length > 0
}

/** Full medication label (label, or INN + strength as a fallback). */
export function formatMedicationLabel(line: MedicationLine): string {
  const base = line.label.trim()
  if (base) return base
  return [line.dci, line.strength].filter((s) => s?.trim()).join(' ')
}

/** Is a line fully dispensed (prescribed quantity reached)? False when no quantity was prescribed. */
export function isLineFullyDispensed(line: MedicationLine): boolean {
  if (typeof line.quantity !== 'number' || line.quantity <= 0) return false
  return (line.dispensedQuantity ?? 0) >= line.quantity
}

/**
 * DERIVED status of an active prescription from its lines: `completed` iff EVERY line carries a
 * prescribed quantity and is fully dispensed; otherwise `active`. `cancelled` is an explicit state
 * (never derived) and is therefore not produced here.
 */
export function deriveActivePrescriptionStatus(
  lines: readonly MedicationLine[],
): Exclude<PrescriptionStatus, 'cancelled'> {
  if (lines.length === 0) return 'active'
  return lines.every(isLineFullyDispensed) ? 'completed' : 'active'
}

/**
 * Remaining quantity to dispense on a line. `undefined` when no quantity was prescribed (open-ended
 * dispensing allowed until the prescriber cancels or the pharmacist stops manually).
 */
export function remainingQuantity(line: MedicationLine): number | undefined {
  if (typeof line.quantity !== 'number' || line.quantity <= 0) return undefined
  return Math.max(0, line.quantity - (line.dispensedQuantity ?? 0))
}

/** Does a line still accept dispensing? True when no cap was prescribed or some quantity remains. */
export function hasRemainingToDispense(line: MedicationLine): boolean {
  const rem = remainingQuantity(line)
  return rem === undefined || rem > 0
}

/** Does a prescription still have at least one line that can be dispensed? */
export function prescriptionHasPendingLines(lines: readonly MedicationLine[]): boolean {
  return lines.some(hasRemainingToDispense)
}

/**
 * DERIVED end date of a prescription: `prescribedAt + max(durationDays)`, computed at read time —
 * never a stored column, per the derivation-not-duplication doctrine (the material is already
 * there in `MedicationLine.durationDays`).
 *
 * `undefined` (no auto-expiry) when the prescription has no lines, when ANY line is open-ended (no
 * positive `durationDays` — a chronic treatment continued until explicitly stopped, which must never be
 * silently hidden), or when `prescribedAt` is unparseable. Otherwise the whole prescription expires when
 * its LONGEST-running line does. Duration is a whole number of days added in UTC.
 */
export function prescriptionEndDate(
  rx: Pick<Prescription, 'prescribedAt' | 'lines'>,
): string | undefined {
  if (rx.lines.length === 0) return undefined
  let maxDurationDays = 0
  for (const line of rx.lines) {
    if (
      typeof line.durationDays !== 'number' ||
      !Number.isFinite(line.durationDays) ||
      line.durationDays <= 0
    ) {
      return undefined // open-ended line → the prescription never auto-expires
    }
    maxDurationDays = Math.max(maxDurationDays, line.durationDays)
  }
  const start = new Date(rx.prescribedAt)
  if (Number.isNaN(start.getTime())) return undefined
  const end = new Date(start.getTime())
  end.setUTCDate(end.getUTCDate() + maxDurationDays)
  return end.toISOString()
}

/**
 * Has a prescription's derived end date passed at `nowIso`? Open-ended prescriptions
 * ({@link prescriptionEndDate} `undefined`) are NEVER expired. The boundary is exclusive: a prescription
 * is still active on its exact end instant.
 */
export function isPrescriptionExpired(
  rx: Pick<Prescription, 'prescribedAt' | 'lines'>,
  nowIso: string,
): boolean {
  const end = prescriptionEndDate(rx)
  if (end === undefined) return false
  return new Date(nowIso).getTime() > new Date(end).getTime()
}

/**
 * Ids of the prescriptions a revision REPLACED: every `supersedes` named by a live (non-deleted)
 * prescription in `rows`. A successor of ANY status supersedes — once revised, a
 * prescription stays revised, even if the revision is later cancelled.
 *
 * The one signal every reader of a prescription list uses to stop presenting a replaced prescription
 * as current: the chart history, the pharmacy queue, the stay snapshot, the FHIR and OMOP exports.
 * A revision leaves the original row untouched and `active` on purpose (the chain lives on the
 * successor), so `status` alone reads it as a treatment still running.
 *
 * `rows` must hold the successors: pass the patient's (or site's) whole list, not a pre-filtered one.
 */
export function supersededPrescriptionIds(
  rows: readonly Pick<Prescription, 'supersedes' | 'del'>[],
): Set<string> {
  const ids = new Set<string>()
  for (const r of rows) if (r.supersedes && r.del !== 1) ids.add(r.supersedes)
  return ids
}
