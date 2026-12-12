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
  return courseEnd(rx.prescribedAt, maxDurationDays)
}

/** `days` whole UTC days after `prescribedAt`; `undefined` when that is not a date. */
function courseEnd(prescribedAt: string, days: number): string | undefined {
  const end = new Date(prescribedAt)
  end.setUTCDate(end.getUTCDate() + days)
  return Number.isNaN(end.getTime()) ? undefined : end.toISOString()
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
 * Days the units handed over last at the dose the prescriber entered. `undefined` when nothing
 * measures it: no structured dose, one counted in mg or mL rather than in the units dispensed, or an
 * "as needed" line, whose takes a day are a ceiling.
 */
function daysOfSupply(line: MedicationLine): number | undefined {
  const { quantity, dose, asNeeded } = line
  if (asNeeded || dose?.unit !== 'unit' || typeof quantity !== 'number') return undefined
  const days = Math.ceil(quantity / (dose.amount * dose.timesPerDay))
  return Number.isFinite(days) && days > 0 ? days : undefined
}

/**
 * Is the patient still taking this treatment at `nowIso`? What the interaction check, the chart
 * summary, the reconciliation and a referral letter call a current treatment.
 *
 * `completed` says that the pharmacy handed everything over, not that the patient has finished it:
 * the course runs on to its end. That end is the longest entered duration or, failing one, the
 * longest supply at the entered dose. With neither, nothing measures the course of a treatment
 * dispensed in full, and it is not called current. One not yet dispensed in full has no such limit
 * ({@link isPrescriptionExpired}). A replaced prescription is the caller's to leave out
 * ({@link supersededPrescriptionIds}).
 */
export function isTreatmentOngoing(
  rx: Pick<Prescription, 'status' | 'prescribedAt' | 'lines'>,
  nowIso: string,
): boolean {
  if (rx.status === 'cancelled') return false
  if (rx.status === 'active') return !isPrescriptionExpired(rx, nowIso)
  const days = rx.lines.map((line) =>
    typeof line.durationDays === 'number' && line.durationDays > 0
      ? line.durationDays
      : (daysOfSupply(line) ?? 0),
  )
  const longest = Math.max(0, ...days)
  const end = longest > 0 ? courseEnd(rx.prescribedAt, longest) : undefined
  return end !== undefined && new Date(nowIso).getTime() <= new Date(end).getTime()
}

/** What a reader of a list of prescriptions is told of each. */
export type PrescriptionStanding = 'ongoing' | 'ended' | 'dispensed' | 'cancelled' | 'superseded'

/**
 * Where a prescription stands at `nowIso`. Its `status` follows the pharmacy: `active` says that
 * something is left to hand over, years after the last take, and `completed` that nothing is, on the
 * first day of a treatment for life. `dispensed` is said when nothing more is known of the course.
 */
export function prescriptionStanding(
  rx: Pick<Prescription, 'status' | 'prescribedAt' | 'lines'>,
  superseded: boolean,
  nowIso: string,
): PrescriptionStanding {
  if (superseded) return 'superseded'
  if (rx.status === 'cancelled') return 'cancelled'
  if (isTreatmentOngoing(rx, nowIso)) return 'ongoing'
  return rx.status === 'completed' ? 'dispensed' : 'ended'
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
