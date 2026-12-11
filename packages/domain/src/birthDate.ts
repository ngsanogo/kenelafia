import type { BirthDatePrecision } from './entities'

/**
 * Birth date with variable precision (exact DOB is often unknown). Preserves input intent and always
 * derives a canonical `YYYY-MM-DD` for age, sorting and dedup. Pure; `today` is injectable.
 */

export type BirthDateInput =
  | { precision: 'day'; date: string } // entered 'YYYY-MM-DD'
  | { precision: 'month'; year: number; month: number } // known month + year
  | { precision: 'year'; year: number } // year only
  | { precision: 'estimated-age'; age: number } // estimated age in years

export interface CanonicalBirthDate {
  birthDate: string // canonical 'YYYY-MM-DD' (never empty)
  birthDatePrecision: BirthDatePrecision
  birthDateEstimated: boolean
  birthDateRaw?: string // trace of original input ("1990", "~28 ans", "05/1994")
  estimatedAgeYears?: number
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Converts variable-precision input to canonical form. Assumes input is already validated. */
export function canonicalizeBirthDate(
  input: BirthDateInput,
  today: Date = new Date(),
): CanonicalBirthDate {
  switch (input.precision) {
    case 'day':
      return { birthDate: input.date, birthDatePrecision: 'day', birthDateEstimated: false }
    case 'month':
      // 1st of month: least-bad mid-granularity when only the month is known.
      return {
        birthDate: `${input.year}-${pad2(input.month)}-01`,
        birthDatePrecision: 'month',
        birthDateEstimated: true,
        birthDateRaw: `${pad2(input.month)}/${input.year}`,
      }
    case 'year':
      // Mid-year (July 1): minimizes maximum age error when only the year is known.
      return {
        birthDate: `${input.year}-07-01`,
        birthDatePrecision: 'year',
        birthDateEstimated: true,
        birthDateRaw: String(input.year),
      }
    case 'estimated-age': {
      // Estimated age N → date such that age is exactly N today.
      const y = today.getUTCFullYear() - input.age
      const m = today.getUTCMonth() // 0-based
      // Clamp day to month length in target year (e.g. Feb 29 in a non-leap year).
      const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
      const d = Math.min(today.getUTCDate(), daysInMonth)
      return {
        birthDate: `${y}-${pad2(m + 1)}-${pad2(d)}`,
        birthDatePrecision: 'estimated-age',
        birthDateEstimated: true,
        birthDateRaw: `~${input.age} ans`,
        estimatedAgeYears: input.age,
      }
    }
  }
}

/** Age in completed years (UTC, calendar days). */
export function ageYears(birthDate: string, at: Date = new Date()): number {
  const [y, m, d] = birthDate.split('-').map(Number)
  let age = at.getUTCFullYear() - y
  const mo = at.getUTCMonth() + 1
  const day = at.getUTCDate()
  if (mo < m || (mo === m && day < d)) age--
  return age
}

export const MIN_BIRTH_YEAR = 1900
export const MAX_AGE_YEARS = 130

/** Validates a plausible year (input bound, not a clinical rule). */
export function isPlausibleYear(year: number, today: Date = new Date()): boolean {
  return Number.isInteger(year) && year >= MIN_BIRTH_YEAR && year <= today.getUTCFullYear()
}
export function isPlausibleAge(age: number): boolean {
  return Number.isInteger(age) && age >= 0 && age <= MAX_AGE_YEARS
}
