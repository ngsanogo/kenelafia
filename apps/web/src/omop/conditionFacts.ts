import type { Condition } from '@kenelafia/domain/entities'
import type { OmopConditionInput } from '@kenelafia/omop-cdm/build'

/**
 * Curated problem-list Conditions → OMOP `condition_occurrence` (comorbidities absent from visits).
 * Every problem leaves under its local code; its ICD-10 code (the operator's coding pack) joins it
 * only when `disclose` — without clinician-validated content trust it is withheld and counted, never
 * invented. Excludes `entered-in-error`/`refuted`. Free-text never leaves (§5). Date = onset else
 * recorded day.
 */
export function projectConditionFacts(
  conditions: readonly Condition[],
  disclose: boolean,
): { conditions: OmopConditionInput[]; withheld: number } {
  const out: OmopConditionInput[] = []
  let withheld = 0
  for (const c of exportableConditions(conditions)) {
    if (c.icd10 && !disclose) withheld += 1
    out.push({
      startDate: conditionDay(c),
      ...(c.icd10 && disclose ? { icd10: c.icd10 } : {}),
      localCode: c.code,
      encounterId: c.encounterId,
    })
  }
  return { conditions: out, withheld }
}

/** Dates of exportable curated problems — widen the observation period. */
export function conditionEventDates(conditions: readonly Condition[]): string[] {
  return exportableConditions(conditions).map(conditionDay)
}

function exportableConditions(conditions: readonly Condition[]): Condition[] {
  return conditions.filter(
    (c) => c.verificationStatus !== 'entered-in-error' && c.verificationStatus !== 'refuted',
  )
}

function conditionDay(c: Condition): string {
  return (c.onsetDate ?? c.recordedAt).slice(0, 10)
}
