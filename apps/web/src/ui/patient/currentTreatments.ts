import type { MedicationLine, Prescription } from '@kenelafia/domain/entities'
import { formatMedicationLabel } from '@kenelafia/domain/prescription'

/** One medication the patient is taking, however many current prescriptions name it. */
export interface CurrentTreatment {
  key: string
  line: MedicationLine
  /** Current prescriptions that name this medication at this dosage. */
  count: number
  /** The latest of them. */
  lastPrescribedAt: string
}

/**
 * The lines of the current prescriptions, one per medication and dosage: a renewal does not repeat
 * the drug, and the count says it was prescribed more than once. A different dosage stays its own
 * line. Most recently prescribed first.
 */
export function currentTreatments(
  prescriptions: readonly Pick<Prescription, 'lines' | 'prescribedAt'>[],
): CurrentTreatment[] {
  const byKey = new Map<string, CurrentTreatment>()
  for (const rx of prescriptions) {
    const seen = new Set<string>()
    for (const line of rx.lines) {
      const key = [formatMedicationLabel(line), line.dosage]
        .map((part) => part.trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr'))
        .join('|')
      if (seen.has(key)) continue
      seen.add(key)
      const known = byKey.get(key)
      if (!known) {
        byKey.set(key, { key, line, count: 1, lastPrescribedAt: rx.prescribedAt })
        continue
      }
      known.count += 1
      if (rx.prescribedAt > known.lastPrescribedAt) {
        known.line = line
        known.lastPrescribedAt = rx.prescribedAt
      }
    }
  }
  return [...byKey.values()].sort((a, b) => b.lastPrescribedAt.localeCompare(a.lastPrescribedAt))
}
