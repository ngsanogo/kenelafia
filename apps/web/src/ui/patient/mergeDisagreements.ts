import { S, fmt } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { normalizeName, onlyDigits } from '@/core/phonetics'
import { describeCoverage } from './coverageLabels'
import { birthDateLabel, genderLabel, rhesusLabel } from './patientLabels'

/** « 76 00 11 22 » and « 76001122 » are one number. */
const bare = (value: string): string => value.replace(/[\s.-]/g, '')

/** « Traoré » and « TRAORE » are one name, « Jumeau 1 » and « Jumeau 2 » are two. */
const nameKey = (value: string): string => `${normalizeName(value)} ${onlyDigits(value)}`

export interface MergeDisagreement {
  field: string
  /** What the surviving form says, and keeps. */
  kept: string
  /** What the duplicate's form says, and no screen will show after the merge. */
  other: string
}

/** A value the form states; `unknown` is the sentinel for a question left open. */
const stated = <T extends string>(value: T | undefined): T | undefined =>
  value && value !== 'unknown' ? value : undefined

const contact = (name: string | undefined, phone: string | undefined): string | undefined =>
  [name?.trim(), phone?.trim()].filter(Boolean).join(' ') || undefined

/**
 * Where two forms contradict each other on what tells one person from another, or would be missed.
 * A merge keeps the survivor's answer and cannot be undone: whoever merges reads these first.
 * A question only one of the two answers is no contradiction, the merge takes its answer; death
 * excepted, which it carries from neither.
 */
export function mergeDisagreements(
  survivor: Patient,
  duplicate: Patient,
  currency: string,
): MergeDisagreement[] {
  const said = (
    p: Patient,
  ): [field: string, value: string | undefined, key?: (value: string) => string][] => {
    const gender = stated(p.gender)
    const rhesus = stated(p.rhesus)
    return [
      [S.patient.family, p.family, nameKey],
      [S.patient.given, p.given.join(' '), nameKey],
      [S.patient.gender, gender && genderLabel(gender)],
      [S.patient.birthDate, birthDateLabel(p)],
      [S.patient.deceased, p.deceasedBoolean ? S.common.yes : S.common.no],
      [S.patient.bloodGroup, stated(p.bloodGroup)],
      [S.patient.rhesus, rhesus && rhesusLabel(rhesus)],
      [S.patient.phone, p.phone?.trim() || undefined],
      [S.patient.emergencyContact, contact(p.emergencyContactName, p.emergencyContactPhone)],
      [S.patient.trustedPerson, contact(p.trustedPersonName, p.trustedPersonPhone)],
      [S.patient.coverage, p.coverage && describeCoverage(p.coverage, currency)],
    ]
  }
  const others = said(duplicate)
  return said(survivor).flatMap(([field, kept, key = bare], i) => {
    const other = others[i][1]
    return kept && other && key(kept) !== key(other) ? [{ field, kept, other }] : []
  })
}

export const disagreementText = (d: MergeDisagreement): string =>
  fmt(S.patient.mergeDisagreementLine, { ...d })
