import type { AllergyIntolerance, ClinicalReportPurpose, Prescription } from '@kenelafia/domain/entities'
import { isPrescribableLine } from '@kenelafia/domain/prescription'
import type { PatientProblem } from '@/repo/patientProblems'
import { unlistedAllergySummary } from '@/clinical/allergySummary'
import type { ReportLetter } from './consultationReport'

/**
 * The block a referral or counter-referral letter freezes at signature: what the receiving
 * clinician must know before anything else. Pure: the chart's own wording, as it stands, with no
 * assertion of the software's own — a list the chart does not hold stays empty, and the letter
 * says so rather than inventing.
 */
export interface ReportLetterInput {
  purpose: ClinicalReportPurpose
  recipient: string
  /** Active allergies (`listActivePatientAllergies`). */
  allergies: readonly AllergyIntolerance[]
  /** The identity form's free-text allergies: carried when the list above does not say them. */
  allergiesSummary?: string
  /** Current treatments (`listPatientCurrentPrescriptions`). */
  prescriptions: readonly Prescription[]
  /**
   * Treatments taken outside our prescriptions, each already worded with its source
   * (`externalTreatmentLabel`) and how it is taken. Listed after the prescribed ones.
   */
  externalTreatments?: readonly string[]
  /** Active problems (`listActiveProblems`). */
  problems: readonly PatientProblem[]
}

/** Each item once, in the order met: two prescriptions of one line are one treatment. */
function unique(items: readonly string[]): string[] {
  return [...new Set(items)]
}

export function buildReportLetter(input: ReportLetterInput): ReportLetter | undefined {
  if (input.purpose !== 'referral' && input.purpose !== 'counter-referral') return undefined
  return {
    purpose: input.purpose,
    recipient: input.recipient.trim(),
    allergies: unique(
      input.allergies
        .map((a) => (a.reaction?.trim() ? `${a.allergenLabel} — ${a.reaction.trim()}` : a.allergenLabel))
        .concat(unlistedAllergySummary(input, input.allergies) ?? []),
    ),
    treatments: unique(
      input.prescriptions
        .flatMap((rx) =>
          rx.lines.filter(isPrescribableLine).map((l) => `${l.label} — ${l.dosage.trim()}`),
        )
        .concat(input.externalTreatments ?? []),
    ),
    problems: unique(input.problems.map((p) => (p.code ? `${p.label} (${p.code})` : p.label))),
  }
}
