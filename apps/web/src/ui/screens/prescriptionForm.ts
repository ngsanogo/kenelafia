import type {
  DoseUnit,
  MedicationForm,
  MedicationLine,
  MedicationRoute,
  StructuredDose,
} from '@kenelafia/domain/entities'
import { S, fmt } from '@/i18n'
import { getIntlLocaleTag } from '@/i18n/locale'
import type { MedicationCatalogItem } from '@kenelafia/domain/prescriptionCatalog'
import { catalogMedicationLabel } from '@/ui/pharmacy/medicationText'
import { checkPrescriptionSafety } from '@kenelafia/domain/prescriptionSafety'
import { clinicalSafetyDisabled } from '@/demo/config'
import { parseTypedNumber } from '@/ui/common/typedNumber'

/**
 * Pure form helpers for the prescription screen (no React, no I/O) — bridges the editable draft rows
 * (`DraftLine`, all-string fields) to the domain `MedicationLine`, and classifies a row so the UI never
 * silently drops a medication whose posology was forgotten. Extracted from the screen so it is unit
 * testable and free of the react-refresh export constraint.
 */

/** One editable row in the prescription form (numeric fields kept as raw strings until submit). */
export interface DraftLine {
  code?: string
  label: string
  dci?: string
  form?: MedicationForm
  strength?: string
  dosage: string
  route: MedicationRoute | ''
  frequency: string
  durationDays: string
  quantity: string
  instructions: string
  /** "As needed" (PRN). Carried through a revision: dropping it would turn an on-demand drug into a regular one. */
  asNeeded?: boolean
  asNeededReason: string
  /** Structured dose, as typed: amount per take (a comma or a dot), its unit, and takes per day. */
  doseAmount: string
  doseUnit: DoseUnit
  timesPerDay: string
}

export function emptyLine(): DraftLine {
  return {
    label: '',
    dosage: '',
    route: '',
    frequency: '',
    durationDays: '',
    quantity: '',
    instructions: '',
    asNeededReason: '',
    doseAmount: '',
    doseUnit: 'unit',
    timesPerDay: '',
  }
}

/** A draft row pre-filled from a catalog medication (label/INN/form/strength); posology stays empty. */
export function lineFromCatalog(m: MedicationCatalogItem): DraftLine {
  return {
    ...emptyLine(),
    code: m.code,
    label: catalogMedicationLabel(m),
    dci: m.dci,
    form: m.form,
    strength: m.strength,
  }
}

/**
 * Prefill the revise form from a sealed prescription's lines. Numeric fields become decimal
 * strings so the inputs stay editable; missing optionals become empty strings.
 */
export function linesFromMedication(
  lines: readonly Omit<MedicationLine, 'dispensedQuantity'>[],
): DraftLine[] {
  return lines.map((l) => ({
    code: l.code,
    label: l.label,
    dci: l.dci,
    form: l.form,
    strength: l.strength,
    dosage: l.dosage,
    route: l.route ?? '',
    frequency: l.frequency ?? '',
    durationDays: l.durationDays != null ? String(l.durationDays) : '',
    quantity: l.quantity != null ? String(l.quantity) : '',
    instructions: l.instructions ?? '',
    asNeeded: l.asNeeded === true ? true : undefined,
    asNeededReason: l.asNeededReason ?? '',
    doseAmount: l.dose ? String(l.dose.amount) : '',
    doseUnit: l.dose?.unit ?? 'unit',
    timesPerDay: l.dose ? String(l.dose.timesPerDay) : '',
  }))
}

/**
 * A positive whole number (≥ 1), read like every other typed number. A grouped thousand stays a
 * thousand (`1.000` on a French screen is not 1). A whole number written with a decimal mark
 * (`1,0`, `1.0`) is that integer. Anything else → undefined.
 */
export function parsePositiveInt(raw: string): number | undefined {
  const n = parseTypedNumber(raw, 0) ?? parseTypedNumber(raw, 6)
  return n !== undefined && Number.isInteger(n) && n >= 1 ? n : undefined
}

/**
 * A positive amount, read like every other typed number. A mark that could be a decimal or a
 * thousand is not a dose: `1.000` used to be stored as 1.
 */
export function parsePositiveAmount(raw: string): number | undefined {
  const n = parseTypedNumber(raw, 6)
  return n !== undefined && n > 0 ? n : undefined
}

/**
 * The structured dose of a row: `'none'` when both numbers are empty, the dose when both are valid,
 * `'invalid'` when only one is filled or either cannot be read. An invalid dose holds the row back:
 * dropping it silently would leave the dose check reading a posology the prescriber did not give.
 */
export function draftDose(l: DraftLine): StructuredDose | 'none' | 'invalid' {
  const amountRaw = l.doseAmount.trim()
  const timesRaw = l.timesPerDay.trim()
  if (amountRaw === '' && timesRaw === '') return 'none'
  const amount = parsePositiveAmount(amountRaw)
  const timesPerDay = parsePositiveInt(timesRaw)
  if (amount === undefined || timesPerDay === undefined || timesPerDay > 24) return 'invalid'
  return { amount, unit: l.doseUnit, timesPerDay }
}

/** Every dose unit, in the order the form offers them; the record fails the build if one is missing. */
const DOSE_UNIT_ORDER: Record<DoseUnit, number> = { unit: 0, mg: 1, mL: 2 }
export const DOSE_UNITS = (Object.keys(DOSE_UNIT_ORDER) as DoseUnit[]).sort(
  (a, b) => DOSE_UNIT_ORDER[a] - DOSE_UNIT_ORDER[b],
)

const plural = (n: number): 'one' | 'other' => (n >= 2 ? 'other' : 'one')

/** The unit of a dose as read on a prescription, in the form's own words for a tablet or capsule. */
export function doseUnitLabel(unit: DoseUnit, form: MedicationForm | undefined, amount: number): string {
  const D = S.prescription.dose
  if (unit === 'mg') return D.unitMg
  if (unit === 'mL') return D.unitMl
  const nouns = form === 'tablet' || form === 'capsule' ? D.units[form] : D.units.unit
  return nouns[plural(amount)]
}

/** "1 comprimé", "2,5 mL": what a row prints as its posology when only the numbers were typed. */
function composeDosage(dose: StructuredDose, form: MedicationForm | undefined): string {
  return fmt(S.prescription.dose.composedDosage, {
    amount: new Intl.NumberFormat(getIntlLocaleTag()).format(dose.amount),
    unit: doseUnitLabel(dose.unit, form, dose.amount),
  })
}

/** "3 fois par jour", or "jusqu’à 3 fois par jour" on an "as needed" line. */
function composeFrequency(dose: StructuredDose, asNeeded: boolean): string {
  const D = S.prescription.dose
  const forms = asNeeded ? D.composedFrequencyAsNeeded : D.composedFrequency
  return fmt(forms[plural(dose.timesPerDay)], { count: dose.timesPerDay })
}

/**
 * The line a row stands for. Its texts are the prescriber's; when the posology or the frequency was
 * left empty and the dose was typed as numbers, they are written from those numbers — so a print, an
 * export or an older workstation reads the same posology the dose check reads.
 */
export function toMedicationLine(d: DraftLine): Omit<MedicationLine, 'dispensedQuantity'> {
  const parsed = draftDose(d)
  const dose = typeof parsed === 'object' ? parsed : undefined
  const asNeeded = d.asNeeded === true
  const reason = d.asNeededReason.trim()
  return {
    code: d.code,
    label: d.label.trim(),
    dci: d.dci,
    form: d.form,
    strength: d.strength,
    dosage: d.dosage.trim() || (dose ? composeDosage(dose, d.form) : ''),
    route: d.route || undefined,
    frequency: d.frequency.trim() || (dose ? composeFrequency(dose, asNeeded) : undefined),
    durationDays: parsePositiveInt(d.durationDays),
    quantity: parsePositiveInt(d.quantity),
    instructions: d.instructions.trim() || undefined,
    asNeeded: asNeeded ? true : undefined,
    asNeededReason: asNeeded && reason ? reason : undefined,
    dose,
  }
}

export type LineState = 'complete' | 'blank' | 'incomplete'

/**
 * A row is `complete` (label + posology, prescribable), fully `blank` (an untouched spare row, safe to
 * ignore), or `incomplete` (has some content but is missing label or posology, or carries a dose in
 * numbers that cannot be read). The posology is the text, or the dose typed as numbers. An `incomplete` row must
 * block issuing — silently dropping it would be a silent medication omission.
 */
export function lineState(l: DraftLine): LineState {
  const hasLabel = l.label.trim().length > 0
  const dose = draftDose(l)
  const hasDosage = l.dosage.trim().length > 0 || typeof dose === 'object'
  if (hasLabel && hasDosage && dose !== 'invalid') return 'complete'
  const hasAnything =
    hasLabel ||
    hasDosage ||
    dose !== 'none' ||
    l.asNeededReason.trim().length > 0 ||
    l.frequency.trim().length > 0 ||
    l.durationDays.trim().length > 0 ||
    l.quantity.trim().length > 0 ||
    l.instructions.trim().length > 0 ||
    l.route !== '' ||
    l.asNeeded === true
  return hasAnything ? 'incomplete' : 'blank'
}

/** Can the prescription be issued? At least one complete line and no content-bearing incomplete line. */
export function canIssueLines(lines: readonly DraftLine[]): boolean {
  const states = lines.map(lineState)
  return states.includes('complete') && !states.includes('incomplete')
}

/**
 * The full issue gate: complete lines AND no unanswered safety block.
 *
 * Kept here, pure, rather than composed inline in the screen — this repo tests the form helpers and
 * not the React tree, and a gate that only exists inside a component is a gate no test can reach.
 * `prescribe` enforces the same rule independently; this one exists so the button reflects it,
 * never so it can replace it.
 */
export function canIssuePrescription(
  lines: readonly DraftLine[],
  findings: readonly { severity: 'blocking' | 'warning' }[],
  overrideReason: string,
): boolean {
  if (!canIssueLines(lines)) return false
  const blocked = findings.some((f) => f.severity === 'blocking')
  return !blocked || overrideReason.trim().length > 0
}

/** Which of the three patient reads behind the safety barrier failed (not "returned nothing"). */
export interface SafetyReadFailures {
  allergies: boolean
  weight: boolean
  pregnancy: boolean
  /** Active treatments on other prescriptions (duplicate / interaction against ongoing). */
  activeTreatments: boolean
}

/**
 * The failed reads that leave a check these lines need undone — issuing waits until a retry succeeds.
 *
 * A failed read is not an empty one: an allergy list that could not be read is not "no allergy", and
 * a pregnancy that could not be read is not "not pregnant" — fed to the barrier as such, each would
 * clear the prescription silently. So:
 * - allergies: always — the allergy cross-check reads every line;
 * - activeTreatments: always — a missing list would clear duplicates and interactions against ongoing;
 * - weight: when the dose barrier engages with a line (a probe without weight raises a dose finding);
 * - pregnancy: when the pregnancy barrier would engage with a line were the patient pregnant.
 * A read that failed but that these lines do not need holds nothing: a paracetamol tablet for an
 * unweighed adult is not made safer by refusing it. The repository re-runs the barrier at write and
 * refuses on a read that throws (`prescribe`), so this only decides what the button and the banner say.
 */
export function failedSafetyReadsNeeded(
  lines: readonly Omit<MedicationLine, 'dispensedQuantity'>[],
  failed: SafetyReadFailures,
  ageYears: number | undefined,
): (keyof SafetyReadFailures)[] {
  if (clinicalSafetyDisabled()) return []
  const needed: (keyof SafetyReadFailures)[] = []
  if (lines.length === 0) return needed
  if (failed.allergies) needed.push('allergies')
  if (failed.activeTreatments) needed.push('activeTreatments')
  if (failed.weight) {
    const probe = checkPrescriptionSafety(lines, [], { ageYears })
    if (probe.some((f) => f.kind.startsWith('dose-'))) needed.push('weight')
  }
  if (failed.pregnancy) {
    const probe = checkPrescriptionSafety(lines, [], { ageYears, weightKg: 70, pregnancy: {} })
    if (probe.some((f) => f.kind.startsWith('pregnancy-'))) needed.push('pregnancy')
  }
  return needed
}
