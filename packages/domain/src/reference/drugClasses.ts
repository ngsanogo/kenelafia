/**
 * Pharmacological families the safety tables name: the join key between the medication catalogue
 * and the allergy, pregnancy and interaction rules.
 *
 * These are the project's own codes, chosen for the rules this repository carries. They are not a
 * drug classification: a family exists here only because a rule names it. A licensed classification
 * is not shipped (root `NOTICE`); the warehouse maps a local medication code to one through
 * `concept_mapping`.
 *
 * ⛔ §7 — which medicine belongs to which family is a clinical assertion awaiting validation, signed
 * with the content pack like the rules that read it.
 */
export const DRUG_CLASSES = [
  'penicillin',
  'sulfonamide',
  'nsaid',
  /** A salicylate at an analgesic dose. Low-dose antiplatelet aspirin is not in this family. */
  'analgesic-salicylate',
  'opioid',
  'amide-local-anaesthetic',
  'fluoroquinolone',
  'benzimidazole',
] as const

export type DrugClass = (typeof DRUG_CLASSES)[number]

/** Does a medicine placed in `classes` belong to one of `named`? */
export function inAnyClass(classes: readonly DrugClass[], named: readonly DrugClass[]): boolean {
  return named.some((c) => classes.includes(c))
}
