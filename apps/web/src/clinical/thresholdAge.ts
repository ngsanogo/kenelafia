import type { ThresholdDef } from './types'

/** First age (years) treated as adult for default clinical thresholds (pregnancy / general medicine). */
export const ADULT_AGE_MIN_YEARS = 18

/**
 * Default thresholds without an age window apply to adults (≥ {@link ADULT_AGE_MIN_YEARS}), except
 * when `pregnant === true` — antenatal defaults must still fire for adolescent pregnancies.
 * §7.1: listed for clinician sign-off in `docs/clinical-thresholds-to-validate.md`. Explicit
 * `ageMinYears` / `ageMaxYears` always win. Unknown age keeps adult-default behaviour.
 */
export function thresholdMatchesAge(
  t: Pick<ThresholdDef, 'ageMinYears' | 'ageMaxYears'>,
  ageYears: number | undefined,
  pregnant?: boolean,
): boolean {
  const explicitWindow = t.ageMinYears != null || t.ageMaxYears != null
  if (!explicitWindow && pregnant === true) return true

  const min = t.ageMinYears ?? ADULT_AGE_MIN_YEARS
  const max = t.ageMaxYears ?? Number.POSITIVE_INFINITY

  if (ageYears == null) {
    return max >= ADULT_AGE_MIN_YEARS
  }
  return ageYears >= min && ageYears <= max
}

export function isPediatricAge(ageYears: number): boolean {
  return ageYears < ADULT_AGE_MIN_YEARS
}
