/**
 * Pregnancy contraindications by family and trimester — the DATA the pregnancy barrier evaluates
 * (third sibling of the allergy and dose tables).
 *
 * ⛔ §7 STOP POINT (MEDICAL LOGIC). Every row is a CLINICAL ASSERTION awaiting validation, and here
 * the stakes are DOUBLE, spelled out because it is the whole difficulty of the issue: a wrong rule
 * harms BOTH ways — letting through what should be blocked, but also blocking what should be allowed.
 * The canonical trap of this deployment context is sulfadoxine-pyrimethamine, which is IPTp — a
 * RECOMMENDED antenatal prescription. It is deliberately absent from this table, and no antimalarial
 * family appears here, so the commonest ANC treatment is never opposed. Same for low-dose aspirin
 * (pre-eclampsia prophylaxis): the NSAID rule matches the ANALGESIC salicylate family and NOT the
 * antiplatelet packaging.
 *
 * Like the allergen table, these rules are DATA on purpose, projected into the SIGNED content pack
 * (`registry.ts`): a clinician's correction is a re-signature (`pnpm content:sign`), not a release.
 * The ENGINE that reads them (`domain/prescriptionSafety.ts`) is code and lives outside this file.
 *
 * Matching is by family (`drugClasses`), exactly as the allergen table does. A line is checked
 * through the families of its catalog code; a free-text line belongs to none and is not evaluated
 * here.
 */
import type { DrugClass } from './drugClasses'

/** Trimester of pregnancy (1 = weeks 0–13, 2 = 14–27, 3 = 28+). */
export type Trimester = 1 | 2 | 3

/** One pregnancy contraindication for a family, scoped to the trimesters where it applies. */
export interface PregnancyContraindicationDef {
  /** Stable local id. */
  code: string
  /** Clinical class label (French — clinical working language, like the allergen labels). */
  frLabel: string
  /**
   * Families this contraindication covers. A prescribed line matches when its medicine belongs to
   * one of them. ⛔ Each one is a clinical assertion (§7): widening or narrowing it changes which
   * molecules are opposed, in both directions.
   */
  classes: readonly DrugClass[]
  /**
   * Trimesters in which the rule applies. A rule covering all three fires on pregnancy alone; a
   * trimester-specific rule needs a known gestational age, and reports `pregnancy-unverifiable` when
   * the age cannot be computed (no LMP) rather than guessing.
   */
  trimesters: readonly Trimester[]
  /**
   * `blocking` for an absolute contraindication (overridable only with a written reason), `warning`
   * for a relative one. Kept conservative on purpose: over-blocking a drug that is sometimes the only
   * option is itself a documented harm (see the module header).
   */
  severity: 'blocking' | 'warning'
}

export const PREGNANCY_CONTRAINDICATIONS: readonly PregnancyContraindicationDef[] = [
  {
    // NSAIDs and analgesic-dose salicylates in the THIRD trimester: premature closure of the ductus
    // arteriosus and oligohydramnios — an absolute, well-established contraindication.
    code: 'AINS-T3',
    frLabel: 'AINS',
    // NSAIDs (ibuprofen) and salicylic acid as an analgesic (ASA-500), NOT low-dose antiplatelet
    // aspirin, which is RECOMMENDED for pre-eclampsia prophylaxis.
    classes: ['nsaid', 'analgesic-salicylate'],
    trimesters: [3],
    severity: 'blocking',
  },
  {
    // Fluoroquinolones throughout pregnancy: avoided over articular-cartilage concerns. RELATIVE, not
    // absolute — they remain an option when no safer alternative exists, hence a warning, not a block.
    code: 'FQ-GROSSESSE',
    frLabel: 'Fluoroquinolone',
    classes: ['fluoroquinolone'],
    trimesters: [1, 2, 3],
    severity: 'warning',
  },
  {
    // Benzimidazole anthelmintics in the FIRST trimester: WHO defers deworming to after the first
    // trimester. A caution, not an absolute bar — the treatment is given later in the same pregnancy.
    code: 'ANTHELM-T1',
    frLabel: 'Antihelminthique (benzimidazolé)',
    classes: ['benzimidazole'],
    trimesters: [1],
    severity: 'warning',
  },
] as const

/** Structural trimester boundaries (weeks of completed gestation) — NOT a clinical assertion. */
export function trimesterOfWeeks(weeks: number): Trimester {
  if (weeks < 14) return 1
  if (weeks < 28) return 2
  return 3
}
