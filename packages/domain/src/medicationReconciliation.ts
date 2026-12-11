/**
 * Ambulatory medication reconciliation — pure compare of structured usual meds
 * (active prescription lines, then external treatments) to lines being prescribed now.
 *
 * ⛔ §7: matching is lexical (code / DCI / label). It never decides what to continue,
 * stop or change; the clinician does. Display labels stay in the UI.
 */
import type {
  MedicationLine,
  MedicationStatement,
  MedicationStatementSource,
  Prescription,
} from './entities'
import { normalizeStockLabel } from './pharmacy'

/** Identity key for matching lines across prescriptions (not for display). */
export function medicationMatchKey(line: Pick<MedicationLine, 'code' | 'dci' | 'label'>): string {
  const code = line.code?.trim()
  if (code) return `code:${code}`
  const dci = line.dci?.trim()
  if (dci) return `dci:${normalizeStockLabel(dci)}`
  return `label:${normalizeStockLabel(line.label)}`
}

export interface UsualLineRef {
  line: MedicationLine
  /** The active prescription it comes from; absent for an external treatment. */
  prescriptionId?: string
  /** When it was prescribed, or recorded for an external treatment. */
  prescribedAt: string
  /** Set when the patient takes it outside this facility's prescriptions. */
  external?: { statementId: string; source: MedicationStatementSource }
}

/**
 * An external treatment as a medication line, for the checks that compare lines. `label` lets the
 * screen name it with its source; matching never reads it when a code or an INN is known.
 */
export function externalTreatmentLine(
  statement: Pick<MedicationStatement, 'label' | 'code' | 'dci' | 'dosage'>,
  label: string = statement.label,
): MedicationLine {
  const line: MedicationLine = { label, dosage: statement.dosage ?? '' }
  if (statement.code) line.code = statement.code
  if (statement.dci) line.dci = statement.dci
  return line
}

export interface ReconciliationPair {
  key: string
  usual: UsualLineRef
  prescribed: MedicationLine
}

export interface MedReconciliationResult {
  continued: ReconciliationPair[]
  changed: ReconciliationPair[]
  new: MedicationLine[]
  stopped: UsualLineRef[]
}

function samePosology(a: MedicationLine, b: MedicationLine): boolean {
  return (
    normalizeStockLabel(a.dosage) === normalizeStockLabel(b.dosage) &&
    (a.frequency ?? '') === (b.frequency ?? '') &&
    a.durationDays === b.durationDays &&
    (a.route ?? '') === (b.route ?? '') &&
    a.quantity === b.quantity &&
    Boolean(a.asNeeded) === Boolean(b.asNeeded) &&
    normalizeStockLabel(a.strength ?? '') === normalizeStockLabel(b.strength ?? '')
  )
}

function flattenUsual(
  activeRx: readonly Prescription[],
  excludePrescriptionIds: ReadonlySet<string> | undefined,
  external: readonly MedicationStatement[],
): Map<string, UsualLineRef> {
  const byKey = new Map<string, UsualLineRef>()
  // Newest first: listPatientActivePrescriptions already sorts that way; still pick the
  // first seen key so a later older row does not overwrite.
  for (const rx of activeRx) {
    if (excludePrescriptionIds?.has(rx.id)) continue
    for (const line of rx.lines) {
      const key = medicationMatchKey(line)
      if (key === 'label:' || key === 'dci:') continue
      if (!byKey.has(key)) {
        byKey.set(key, { line, prescriptionId: rx.id, prescribedAt: rx.prescribedAt })
      }
    }
  }
  // A treatment prescribed here wins over the same one reported from outside.
  for (const statement of external) {
    if (statement.status !== 'active') continue
    const line = externalTreatmentLine(statement)
    const key = medicationMatchKey(line)
    if (key === 'label:' || byKey.has(key)) continue
    byKey.set(key, {
      line,
      prescribedAt: statement.recordedAt,
      external: { statementId: statement.id, source: statement.source },
    })
  }
  return byKey
}

/**
 * Compare active prescriptions and external treatments (usual meds) to lines being prescribed.
 * Empty draft lines yield only `stopped` (everything usual is shown as not continued here).
 */
export function compareUsualVsPrescribed(
  activeRx: readonly Prescription[],
  newLines: readonly MedicationLine[],
  options?: {
    excludePrescriptionIds?: readonly string[]
    external?: readonly MedicationStatement[]
  },
): MedReconciliationResult {
  const exclude = options?.excludePrescriptionIds ? new Set(options.excludePrescriptionIds) : undefined
  const usual = flattenUsual(activeRx, exclude, options?.external ?? [])
  const continued: ReconciliationPair[] = []
  const changed: ReconciliationPair[] = []
  const created: MedicationLine[] = []
  const seenKeys = new Set<string>()

  for (const line of newLines) {
    const key = medicationMatchKey(line)
    if (key === 'label:' || key === 'dci:') {
      created.push(line)
      continue
    }
    seenKeys.add(key)
    const prior = usual.get(key)
    if (!prior) {
      created.push(line)
      continue
    }
    const pair: ReconciliationPair = { key, usual: prior, prescribed: line }
    if (samePosology(prior.line, line)) continued.push(pair)
    else changed.push(pair)
  }

  const stopped: UsualLineRef[] = []
  for (const [key, ref] of usual) {
    if (!seenKeys.has(key)) stopped.push(ref)
  }

  return { continued, changed, new: created, stopped }
}

/** True when the compare is worth showing (something besides empty-empty). */
export function reconciliationHasSignal(result: MedReconciliationResult): boolean {
  return (
    result.continued.length > 0 ||
    result.changed.length > 0 ||
    result.new.length > 0 ||
    result.stopped.length > 0
  )
}
