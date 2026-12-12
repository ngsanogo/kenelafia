/**
 * Patient display labels: i18n on top of `@kenelafia/domain/patientDisplay` / `birthDate`.
 * Domain stays label-free; UI and reports import here (same SSOT role as `billingLabels.ts`).
 */
import { S, fmt } from '@/i18n'
import type {
  AdministrativeGender,
  MaritalStatus,
  Patient,
  RhesusFactor,
} from '@kenelafia/domain/entities'
import { formatPatientName as bareName } from '@kenelafia/domain/patientDisplay'
import { ageYears } from '@kenelafia/domain/birthDate'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'

/**
 * Display name with the "non identifié" placeholder when the record is flagged as a provisional
 * identity (§7.1). Gate on the FLAG, never emptiness alone: a raw sealed row also lacks
 * family/given and must still return '' (a declared identity, not decrypted — see slotConflicts).
 */
export function formatPatientName(
  p: Pick<Patient, 'family' | 'given'> & { provisionalIdentity?: boolean },
): string {
  const name = bareName(p)
  if (!name && p.provisionalIdentity) return S.patient.provisionalIdentityName
  return name
}

export function genderLabel(g: AdministrativeGender): string {
  return g === 'female'
    ? S.patient.genderFemale
    : g === 'male'
      ? S.patient.genderMale
      : g === 'other'
        ? S.patient.genderOther
        : S.patient.genderUnknown
}

export function maritalLabel(s: MaritalStatus): string {
  const map: Record<MaritalStatus, string> = {
    single: S.patient.maritalSingle,
    married: S.patient.maritalMarried,
    divorced: S.patient.maritalDivorced,
    widowed: S.patient.maritalWidowed,
    unknown: S.patient.genderUnknown,
  }
  return map[s]
}

export function rhesusLabel(r: RhesusFactor): string {
  return r === 'positive'
    ? S.patient.rhesusPositive
    : r === 'negative'
      ? S.patient.rhesusNegative
      : S.patient.genderUnknown
}

/**
 * A birth date as it was known: an exact day reads as a date ("14 mai 1993"), a month or a year as it
 * was entered. An age that was estimated gives the year it points to: the age itself, written back as
 * typed, would be wrong the year after.
 */
export function birthDateLabel(
  patient: Pick<Patient, 'birthDate' | 'birthDatePrecision' | 'birthDateRaw'>,
): string {
  const { birthDate, birthDatePrecision: precision, birthDateRaw } = patient
  if (precision === 'day') return formatRecordedDate(birthDate)
  if (precision === 'estimated-age') {
    return fmt(S.patient.birthDateAbout, { year: birthDate.slice(0, 4) })
  }
  return birthDateRaw ?? birthDate
}

/** Under this many months, a child's age reads in months: "0 an" tells a newborn from nobody. */
const AGE_IN_MONTHS_BELOW = 24

/**
 * A patient's age as a clinician reads it: days in the first month, months until two years, then
 * years. An estimated birth date stays in years: its months and days would be made up.
 */
export function formatAge(birthDate: string, estimated: boolean, at: Date = new Date()): string {
  if (!estimated) {
    const months = completedMonths(birthDate, at)
    if (months === 0) return S.patient.ageDays(daysSince(birthDate, at))
    if (months > 0 && months < AGE_IN_MONTHS_BELOW) return S.patient.ageMonths(months)
  }
  return S.patient.ageYears(ageYears(birthDate, at), estimated)
}

/** Completed months since a `YYYY-MM-DD` birth date (UTC calendar, as `ageYears`). */
function completedMonths(birthDate: string, at: Date): number {
  const [y, m, d] = birthDate.split('-').map(Number)
  const months = (at.getUTCFullYear() - y) * 12 + (at.getUTCMonth() + 1 - m)
  return at.getUTCDate() < d ? months - 1 : months
}

/** Whole days since a `YYYY-MM-DD` birth date (UTC calendar). */
function daysSince(birthDate: string, at: Date): number {
  const [y, m, d] = birthDate.split('-').map(Number)
  const today = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())
  return Math.round((today - Date.UTC(y, m - 1, d)) / 86_400_000)
}

/** The birth date and the age on one line, for a document: "14 mai 1993 (33 ans)". */
export function birthLine(
  patient: Pick<Patient, 'birthDate' | 'birthDatePrecision' | 'birthDateRaw' | 'birthDateEstimated'>,
  at?: Date,
): string {
  return `${birthDateLabel(patient)} (${formatAge(patient.birthDate, patient.birthDateEstimated, at)})`
}

export function patientAgeLine(p: Pick<Patient, 'birthDate' | 'birthDateEstimated'>): string {
  return formatAge(p.birthDate, p.birthDateEstimated)
}

/** Under the name of somebody to call: who they are among their namesakes, and the number. */
export function patientContactLine(
  p: Pick<Patient, 'gender' | 'birthDate' | 'birthDateEstimated' | 'phone'>,
  /** For a young child without a number: the mother to call instead. */
  mother?: Patient,
): string {
  const number =
    p.phone?.trim() ||
    (mother
      ? fmt(S.patient.motherPhone, {
          name: formatPatientName(mother),
          phone: mother.phone?.trim() ?? '',
        })
      : S.patient.noPhone)
  return [genderLabel(p.gender), patientAgeLine(p), number].join(', ')
}
