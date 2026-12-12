import type { AllergyIntolerance, Patient } from '@kenelafia/domain/entities'
import { foldText } from '@/forms/codedSearch'

/** Letters and digits only: « Pénicilline (choc) » and « pénicilline — Choc » say the same thing. */
const said = (text: string) => foldText(text).replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * The identity form's free-text allergies, when they say more than the structured list; `undefined`
 * when empty or when they only repeat one of its entries.
 *
 * The two live side by side (the form has the free text, the chart has the list), and only the list
 * is checked when prescribing. Whoever shows or sends a patient's allergies needs both: a text that
 * is merely close to an entry is kept, because saying an allergy twice costs less than losing one.
 */
export function unlistedAllergySummary(
  patient: Pick<Patient, 'allergiesSummary'>,
  allergies: readonly Pick<AllergyIntolerance, 'allergenLabel' | 'reaction'>[],
): string | undefined {
  const summary = patient.allergiesSummary?.trim()
  if (!summary) return undefined
  const repeated = allergies.some(
    (a) =>
      said(summary) === said(a.allergenLabel) ||
      said(summary) === said(`${a.allergenLabel}${a.reaction ?? ''}`),
  )
  return repeated ? undefined : summary
}
