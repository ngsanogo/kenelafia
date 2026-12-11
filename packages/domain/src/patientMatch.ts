import { jaroWinkler } from '@kenelafia/core/phonetics'

/**
 * Patient record matching — PURE deterministic scoring.
 *
 * Principle (never blocking, identity constraint): we never AUTOMATICALLY decide there is a duplicate;
 * we PROPOSE similar records to the caregiver, who decides. The score combines name similarity
 * (Jaro-Winkler on already normalized forms, suited to compound / particle surnames) with weak but useful
 * corroboration (same phone, birth year). Two thresholds: {@link MATCH_EXACT} (very strong resemblance)
 * and {@link MATCH_LIKELY} (to verify). Below the floor, nothing is shown. Recalibratable without
 * touching the rest.
 *
 * `reasons` are stable i18n keys under `S.patient.matchReasons` — never raw locale prose.
 */

export const MATCH_LIKELY = 60
export const MATCH_EXACT = 85

export type MatchLevel = 'exact' | 'likely'

/** Stable reason codes — map to `S.patient.matchReasons[code]` in the UI. */
export type MatchReasonCode =
  | 'identicalFamily'
  | 'identicalFamilyReordered'
  | 'similarFamily'
  | 'identicalGiven'
  | 'identicalGivenReordered'
  | 'similarGiven'
  | 'samePhone'
  | 'sameBirthYear'
  | 'differentBirthYear'

export interface MatchInput {
  familyNormalized: string
  givenNormalized: string
  birthYear?: number
  phoneDigits?: string
}

export interface MatchScore {
  score: number // 0..100
  level: MatchLevel | null // null = below floor, not a proposed duplicate
  reasons: MatchReasonCode[]
}

const FAMILY_WEIGHT = 0.6
const GIVEN_WEIGHT = 0.4

/**
 * Sorts tokens of an already normalized name → order-insensitive comparison. No-op on a simple name.
 * We use token-SORT (not token-SET) to avoid artificially inflating the score when a single ubiquitous
 * surname (Traoré, Diallo) is shared.
 */
function tokenSort(s: string): string {
  return s.split(' ').filter(Boolean).sort().join(' ')
}

/** Scores matching between two normalized identities. Symmetric, bounded [0,100]. */
export function scoreMatch(a: MatchInput, b: MatchInput): MatchScore {
  // Order-insensitive tokens: "Coulibaly Traoré" = "Traoré Coulibaly", "Ba Diallo" ≈ "Diallo Ba" —
  // common with compound / particle names. Both sides sorted identically → symmetry and
  // determinism preserved.
  const familyJw = jaroWinkler(tokenSort(a.familyNormalized), tokenSort(b.familyNormalized))
  const givenJw = jaroWinkler(tokenSort(a.givenNormalized), tokenSort(b.givenNormalized))
  let score = (familyJw * FAMILY_WEIGHT + givenJw * GIVEN_WEIGHT) * 100
  const reasons: MatchReasonCode[] = []

  if (familyJw === 1)
    reasons.push(
      a.familyNormalized === b.familyNormalized ? 'identicalFamily' : 'identicalFamilyReordered',
    )
  else if (familyJw >= 0.85) reasons.push('similarFamily')
  if (givenJw === 1)
    reasons.push(a.givenNormalized === b.givenNormalized ? 'identicalGiven' : 'identicalGivenReordered')
  else if (givenJw >= 0.85) reasons.push('similarGiven')

  // Same phone = strong corroboration (but a number may be shared → never decisive alone).
  if (a.phoneDigits && b.phoneDigits && a.phoneDigits === b.phoneDigits) {
    score += 18
    reasons.push('samePhone')
  }

  // Birth year: estimated DOBs vary by ±1 year; a clear gap rules out duplicate.
  if (a.birthYear != null && b.birthYear != null) {
    const diff = Math.abs(a.birthYear - b.birthYear)
    if (diff === 0) {
      score += 8
      reasons.push('sameBirthYear')
    } else if (diff === 1) {
      score += 2
    } else if (diff >= 3) {
      score -= 12
      reasons.push('differentBirthYear')
    }
  }

  score = Math.max(0, Math.min(100, Math.round(score)))
  const level: MatchLevel | null =
    score >= MATCH_EXACT ? 'exact' : score >= MATCH_LIKELY ? 'likely' : null
  return { score, level, reasons }
}
