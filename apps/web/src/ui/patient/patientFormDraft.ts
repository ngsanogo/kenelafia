import type { Patient } from '@kenelafia/domain/entities'
import { emptyBirthDate, type BirthDateDraft } from './BirthDateField'

/** Rebuilds birth-date draft from an existing patient (edit mode). */
export function draftFromPatient(p: Patient): BirthDateDraft {
  const base = emptyBirthDate()
  base.precision = p.birthDatePrecision
  const [y, m] = p.birthDate.split('-')
  if (p.birthDatePrecision === 'day') base.date = p.birthDate
  else if (p.birthDatePrecision === 'month') {
    base.year = y
    base.month = String(Number(m))
  } else if (p.birthDatePrecision === 'year') base.year = y
  else if (p.birthDatePrecision === 'estimated-age') base.age = String(p.estimatedAgeYears ?? '')
  return base
}
