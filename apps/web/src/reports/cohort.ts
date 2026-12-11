/**
 * Cohort engine (spec §5.6): coded criteria → aggregated COUNTS only, never a nominative list.
 * Exportable = match AND research consent. Subjects are non-nominative (`repo/cohort.ts`).
 */

/** `any` = at least one recorded pregnancy. */
export type PregnancyCriterion = 'ongoing' | 'completed' | 'any'

/** Optional criteria; each set criterion narrows (AND). */
export interface CohortCriteria {
  ageMin?: number
  ageMax?: number
  gender?: string
  pregnancyStatus?: PregnancyCriterion
  /** Local diagnosis answer codes. OR across listed codes. */
  diagnosisCodes?: string[]
  /** Concept the patient must have at least one observation for. */
  presentConcept?: string
  /** Non-refuted allergen codes (`ALLERGEN_CATALOG`). OR. */
  allergenCodes?: string[]
  /** Coded history (e.g. `DIABETE_FAM`). OR. */
  historyCodes?: string[]
}

/** Non-nominative patient projection for cohort computation. */
export interface CohortSubject {
  ageYears?: number
  gender?: string
  pregnancyStatuses: string[]
  diagnosisCodes: string[]
  presentConcepts: string[]
  allergenCodes: string[]
  historyCodes: string[]
  /** Research consent already resolved (strict opt-in) — never recomputed here. */
  researchEligible: boolean
}

export interface CohortPreview {
  matching: number
  /** Matching AND research consent. */
  eligible: number
  /** Matching but without consent — excluded from every export. */
  excludedNoConsent: number
  criteria: CohortCriteria
}

export function hasCriteria(c: CohortCriteria): boolean {
  return (
    c.ageMin != null ||
    c.ageMax != null ||
    (c.gender != null && c.gender !== '') ||
    c.pregnancyStatus != null ||
    (c.diagnosisCodes != null && c.diagnosisCodes.length > 0) ||
    (c.presentConcept != null && c.presentConcept !== '') ||
    (c.allergenCodes != null && c.allergenCodes.length > 0) ||
    (c.historyCodes != null && c.historyCodes.length > 0)
  )
}

/** True if the subject matches all set criteria (unset ignored). */
export function matchesCohort(s: CohortSubject, c: CohortCriteria): boolean {
  if (c.ageMin != null && (s.ageYears == null || s.ageYears < c.ageMin)) return false
  if (c.ageMax != null && (s.ageYears == null || s.ageYears > c.ageMax)) return false
  if (c.gender != null && c.gender !== '' && s.gender !== c.gender) return false
  if (c.pregnancyStatus != null) {
    const ok =
      c.pregnancyStatus === 'any'
        ? s.pregnancyStatuses.length > 0
        : s.pregnancyStatuses.includes(c.pregnancyStatus)
    if (!ok) return false
  }
  if (c.diagnosisCodes != null && c.diagnosisCodes.length > 0) {
    if (!c.diagnosisCodes.some((code) => s.diagnosisCodes.includes(code))) return false
  }
  if (c.presentConcept != null && c.presentConcept !== '') {
    if (!s.presentConcepts.includes(c.presentConcept)) return false
  }
  if (c.allergenCodes != null && c.allergenCodes.length > 0) {
    if (!c.allergenCodes.some((code) => s.allergenCodes.includes(code))) return false
  }
  if (c.historyCodes != null && c.historyCodes.length > 0) {
    if (!c.historyCodes.some((code) => s.historyCodes.includes(code))) return false
  }
  return true
}

export function buildCohortPreview(
  subjects: Iterable<CohortSubject>,
  criteria: CohortCriteria,
): CohortPreview {
  let matching = 0
  let eligible = 0
  for (const s of subjects) {
    if (!matchesCohort(s, criteria)) continue
    matching++
    if (s.researchEligible) eligible++
  }
  return { matching, eligible, excludedNoConsent: matching - eligible, criteria }
}
