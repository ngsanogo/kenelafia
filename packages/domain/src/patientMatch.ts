import { jaroWinkler, onlyDigits } from '@kenelafia/core/phonetics'
import type { AdministrativeGender, BirthDatePrecision } from './entities'

/**
 * Patient record matching — PURE deterministic scoring.
 *
 * Principle (never blocking, identity constraint): we never AUTOMATICALLY decide there is a duplicate;
 * we PROPOSE similar records to the caregiver, who decides. The two names carry the score, equally: a
 * surname shared by one person in seven says little, and two people who share it alone are not alike.
 * The birth date, the sex and the phone number then corroborate or rule out. Two thresholds:
 * {@link MATCH_EXACT} (very strong resemblance) and {@link MATCH_LIKELY} (to verify). Below the floor,
 * nothing is shown: a list that names half the register is a list nobody reads. Recalibratable
 * without touching the rest.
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
  | 'differentGiven'
  | 'swappedNames'
  | 'samePhone'
  | 'sameBirthDate'
  | 'sameBirthYear'
  | 'differentBirthYear'
  | 'differentSex'

export interface MatchInput {
  familyNormalized: string
  givenNormalized: string
  /** The given names as written: the normalized ones have lost their digits. */
  given?: readonly string[]
  birthDate?: string
  /** Absent: the date is taken for its year alone. */
  birthDatePrecision?: BirthDatePrecision
  gender?: AdministrativeGender
  phoneDigits?: string
}

export interface MatchScore {
  score: number // 0..100
  level: MatchLevel | null // null = below floor, not a proposed duplicate
  reasons: MatchReasonCode[]
}

/** Both names the same, and nothing else known: likely, never more. */
const NAME_WEIGHT = 40
const SAME_DATE = 15
const SAME_YEAR = 8
const SAME_PHONE = 10
const CONTRADICTION = -25

/** Two unrelated names already score 0.7 to 0.8 in Jaro-Winkler: below this they share nothing. */
const UNRELATED = 0.8
/** "Awa" and "Awa Fatoumata": one form has a name that the other leaves out. */
const ONE_HOLDS_THE_OTHER = 0.8

/** Years a birth year may be off before it speaks against: an age is often estimated at the desk. */
const YEARS_APART = 2
const YEARS_APART_ESTIMATED = 5

/**
 * Sorts tokens of an already normalized name → order-insensitive comparison. No-op on a simple name.
 * "Coulibaly Traoré" = "Traoré Coulibaly", "Ba Diallo" ≈ "Diallo Ba".
 */
function tokenSort(s: string): string {
  return s
    .split(' ')
    .filter(Boolean)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .join(' ')
}

function holds(longer: string, shorter: string): boolean {
  const names = new Set(longer.split(' '))
  return shorter !== '' && shorter.split(' ').every((name) => names.has(name))
}

/** From 0 (two names) to 1 (one name). Both sides sorted identically → symmetric. */
function likeness(a: string, b: string): number {
  const [x, y] = [tokenSort(a), tokenSort(b)]
  if (x === '' || y === '') return 0
  if (x === y) return 1
  const spelling = Math.max(0, (jaroWinkler(x, y) - UNRELATED) / (1 - UNRELATED))
  return holds(x, y) || holds(y, x) ? Math.max(spelling, ONE_HOLDS_THE_OTHER) : spelling
}

/** "Jumeau 1" and "Jumeau 2": two people, whose names differ by a number alone. */
function numberedApart(a: readonly string[] = [], b: readonly string[] = []): boolean {
  const [x, y] = [onlyDigits(a.join(' ')), onlyDigits(b.join(' '))]
  return x !== '' && y !== '' && x !== y
}

function compareBirth(a: MatchInput, b: MatchInput): [points: number, MatchReasonCode | null] {
  if (!a.birthDate || !b.birthDate) return [0, null]
  const dayKnown = a.birthDatePrecision === 'day' && b.birthDatePrecision === 'day'
  if (dayKnown && a.birthDate === b.birthDate) return [SAME_DATE, 'sameBirthDate']
  const apart = Math.abs(Number(a.birthDate.slice(0, 4)) - Number(b.birthDate.slice(0, 4)))
  // Two known days that differ: the year they share corroborates nothing.
  if (apart === 0) return [dayKnown ? 0 : SAME_YEAR, 'sameBirthYear']
  const estimated = a.birthDatePrecision === 'estimated-age' || b.birthDatePrecision === 'estimated-age'
  return apart > (estimated ? YEARS_APART_ESTIMATED : YEARS_APART)
    ? [CONTRADICTION, 'differentBirthYear']
    : [0, null]
}

const SEXES: ReadonlySet<AdministrativeGender | undefined> = new Set(['male', 'female'] as const)

/** Scores matching between two normalized identities. Symmetric, bounded [0,100]. */
export function scoreMatch(a: MatchInput, b: MatchInput): MatchScore {
  const family = likeness(a.familyNormalized, b.familyNormalized)
  const given = numberedApart(a.given, b.given) ? 0 : likeness(a.givenNormalized, b.givenNormalized)
  // The surname typed in the place of the given name, and the other way round.
  const crossed =
    likeness(a.familyNormalized, b.givenNormalized) + likeness(a.givenNormalized, b.familyNormalized)
  const reasons: MatchReasonCode[] = []

  if (crossed > family + given) {
    reasons.push('swappedNames')
  } else {
    if (family === 1)
      reasons.push(
        a.familyNormalized === b.familyNormalized ? 'identicalFamily' : 'identicalFamilyReordered',
      )
    else if (family >= 0.5) reasons.push('similarFamily')
    if (given === 1)
      reasons.push(
        a.givenNormalized === b.givenNormalized ? 'identicalGiven' : 'identicalGivenReordered',
      )
    else if (given >= 0.5) reasons.push('similarGiven')
    else reasons.push('differentGiven')
  }
  let score = Math.max(crossed, family + given) * NAME_WEIGHT

  // A number is often shared by a household: it corroborates, it never decides.
  if (a.phoneDigits && a.phoneDigits === b.phoneDigits) {
    score += SAME_PHONE
    reasons.push('samePhone')
  }
  const [points, birth] = compareBirth(a, b)
  score += points
  if (birth) reasons.push(birth)
  if (SEXES.has(a.gender) && SEXES.has(b.gender) && a.gender !== b.gender) {
    score += CONTRADICTION
    reasons.push('differentSex')
  }

  score = Math.max(0, Math.min(100, Math.round(score)))
  const level: MatchLevel | null =
    score >= MATCH_EXACT ? 'exact' : score >= MATCH_LIKELY ? 'likely' : null
  return { score, level, reasons }
}
