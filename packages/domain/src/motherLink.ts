import { ageYears } from './birthDate'
import type { Patient } from './entities'

/**
 * Mother ↔ child link plausibility (`child.motherId`, FHIR role `MTH`) — typo / impossible-link
 * safeguards, not a clinical care rule. Refuse male "mothers", chronology impossibilities, and
 * extreme maternal ages at birth.
 *
 * Maternal age bounds are administrative defaults. Confirm with a clinician per facility before
 * treating them as medical policy.
 */

/** Youngest plausible maternal age at the child's birth (completed years). */
export const MIN_MATERNAL_AGE_AT_BIRTH_YEARS = 12

/** Oldest plausible maternal age at the child's birth (completed years). */
export const MAX_MATERNAL_AGE_AT_BIRTH_YEARS = 60

/** Stable refusal codes — UI maps them through i18n; never interpolate free text into logs. */
export type MotherLinkRefusalReason =
  'self' | 'not-found' | 'gender-male' | 'born-after-child' | 'too-young-at-birth' | 'too-old-at-birth'

/** Soft signals: link still allowed, caregiver should double-check. */
export type MotherLinkWarningReason = 'gender-not-female'

export type MotherLinkPatient = Pick<Patient, 'id' | 'gender' | 'birthDate'>

export type MotherLinkVerdict =
  { ok: true; warnings: MotherLinkWarningReason[] } | { ok: false; reason: MotherLinkRefusalReason }

/** UTC calendar day from a canonical `YYYY-MM-DD` birth date (no local TZ shift). */
function utcDay(isoDate: string): Date {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

/**
 * Completed years of the mother on the child's birth day — same calendar rule as {@link ageYears}.
 * Only meaningful when both canonical dates are present.
 */
export function maternalAgeAtChildBirth(motherBirthDate: string, childBirthDate: string): number {
  return ageYears(motherBirthDate, utcDay(childBirthDate))
}

/**
 * Whether `mother` may be stored as `child.motherId`. Missing DOBs skip chronology/age checks;
 * pass `null` for an unresolved mother → `not-found`.
 */
export function evaluateMotherLink(
  child: MotherLinkPatient,
  mother: MotherLinkPatient | null | undefined,
): MotherLinkVerdict {
  if (!mother) return { ok: false, reason: 'not-found' }
  if (mother.id === child.id) return { ok: false, reason: 'self' }
  if (mother.gender === 'male') return { ok: false, reason: 'gender-male' }

  const warnings: MotherLinkWarningReason[] = []
  if (mother.gender !== 'female') warnings.push('gender-not-female')

  const motherBirth = mother.birthDate?.trim()
  const childBirth = child.birthDate?.trim()
  if (motherBirth && childBirth) {
    if (motherBirth >= childBirth) return { ok: false, reason: 'born-after-child' }
    const ageAtBirth = maternalAgeAtChildBirth(motherBirth, childBirth)
    if (ageAtBirth < MIN_MATERNAL_AGE_AT_BIRTH_YEARS) {
      return { ok: false, reason: 'too-young-at-birth' }
    }
    if (ageAtBirth > MAX_MATERNAL_AGE_AT_BIRTH_YEARS) {
      return { ok: false, reason: 'too-old-at-birth' }
    }
  }

  return { ok: true, warnings }
}
