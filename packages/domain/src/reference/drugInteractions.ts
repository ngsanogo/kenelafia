/**
 * Drug–drug interaction rules — the DATA the interaction barrier evaluates.
 *
 * ⛔ §7 STOP POINT (MEDICAL LOGIC). Every pair below is a CLINICAL ASSERTION awaiting validation, and
 * the SCOPE itself is a decision: this is a **curated free subset**, not a licensed interaction
 * database (forbids depending on a proprietary one). Its silence on a pair means only that
 * the pair is not in this short list — which is why the barrier WARNS rather than blocks, and why the
 * prescription banner states the perimeter out loud. Do not let it read as a complete check.
 *
 * Like the allergen, dose and pregnancy tables, these rules are DATA on purpose, projected into the
 * SIGNED content pack (`registry.ts`): a clinician's correction is a re-signature (`pnpm content:sign`),
 * not a release. The ENGINE that pairs the prescribed lines (`domain/prescriptionSafety.ts`) is code.
 *
 * Matching is by family (`drugClasses`) on BOTH sides, the mechanism the allergen table uses. A
 * pair fires when two DISTINCT lines of the same prescription each match one side; a free-text
 * line belongs to no family and takes part in none.
 */
import type { DrugClass } from './drugClasses'

/** One interaction between two families, scoped intra-prescription. */
export interface DrugInteractionDef {
  /** Stable local id. */
  code: string
  /** Clinical description of the risk (French — clinical working language, like the allergen labels). */
  frLabel: string
  /**
   * Families on the FIRST side. ⛔ Each one is a clinical assertion (§7): it decides which
   * molecules take part, in both directions.
   */
  classesA: readonly DrugClass[]
  /** Families on the SECOND side. The pair is symmetric — order of the two lines does not matter. */
  classesB: readonly DrugClass[]
  /**
   * `warning` for the shipped set (a partial list must not imply « safe » by its silence).
   * `blocking` is reserved for a pair a clinician validates as contraindicated; severity lives in the
   * data so that promotion is a re-signature, not a code change.
   */
  severity: 'blocking' | 'warning'
}

export const DRUG_INTERACTIONS: readonly DrugInteractionDef[] = [
  {
    // Two anti-aggregant/anti-inflammatory agents together: additive gastrointestinal bleeding and
    // renal risk. Reaches ibuprofen against analgesic-dose aspirin. The analgesic family only:
    // low-dose antiplatelet aspirin is a deliberate co-prescription, not an accident.
    code: 'AINS-SALICYLE',
    frLabel: 'AINS + salicylé : risque hémorragique et rénal additif',
    classesA: ['nsaid'],
    classesB: ['analgesic-salicylate'],
    severity: 'warning',
  },
  {
    // Fluoroquinolone with an NSAID lowers the seizure threshold. Reaches ciprofloxacin against
    // ibuprofen.
    code: 'FQ-AINS',
    frLabel: 'Fluoroquinolone + AINS : abaissement du seuil épileptogène',
    classesA: ['fluoroquinolone'],
    classesB: ['nsaid'],
    severity: 'warning',
  },
] as const
