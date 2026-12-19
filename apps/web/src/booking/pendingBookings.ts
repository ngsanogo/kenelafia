/**
 * Pure helpers over the server's pending online bookings.
 * Desk must treat held slots like local appointments or it double-books them.
 */
import { slotsOverlap, type BookingIdentity, type StaffBooking } from '@kenelafia/api-contract'
import type { Patient } from '@kenelafia/domain/entities'
import { jaroWinkler, normalizeName } from '@/core/phonetics'

export function pendingConflicts(
  bookings: readonly StaffBooking[],
  practitionerId: string,
  start: string,
  end: string,
): StaffBooking[] {
  return bookings
    .filter((b) => b.practitionerId === practitionerId && slotsOverlap(start, end, b.start, b.end))
    .sort((a, b) => a.start.localeCompare(b.start))
}

export function pendingOnDay(bookings: readonly StaffBooking[], day: string): StaffBooking[] {
  return bookings
    .filter((b) => b.start.slice(0, 10) === day)
    .sort((a, b) => a.start.localeCompare(b.start))
}

export function bookingPatientName(identity: Pick<BookingIdentity, 'given' | 'family'>): string {
  return [identity.given, identity.family].filter(Boolean).join(' ')
}

/** Case, spaces and dashes ignored when typing a confirmation code from a phone screen. */
export function normalizeConfirmationCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]+/g, '')
}

export function findByConfirmationCode(
  bookings: readonly StaffBooking[],
  code: string,
): StaffBooking | undefined {
  const wanted = normalizeConfirmationCode(code)
  if (!wanted) return undefined
  return bookings.find((b) => normalizeConfirmationCode(b.confirmationCode) === wanted)
}

export function confirmationCodeNote(code: string): string {
  return `online:${normalizeConfirmationCode(code)}`
}

export type ChartMismatch = 'given' | 'gender' | 'birthDate'

/** Given names this close (Jaro-Winkler, normalised, order-free) count as the same. */
const SAME_GIVEN = 0.85

function sortedTokens(name: string): string {
  return normalizeName(name)
    .split(' ')
    .filter(Boolean)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .join(' ')
}

/**
 * Where a chart contradicts what the patient gave online.
 * Blank sex/birth online contradicts nothing; year-only charts compare on year.
 */
export function chartMismatches(
  identity: Pick<BookingIdentity, 'given' | 'gender' | 'birthDate'>,
  patient: Pick<Patient, 'given' | 'gender' | 'birthDate' | 'birthDatePrecision'>,
): ChartMismatch[] {
  const out: ChartMismatch[] = []
  const given = sortedTokens(identity.given)
  const chartGiven = sortedTokens(patient.given.join(' '))
  if (given && chartGiven && jaroWinkler(given, chartGiven) < SAME_GIVEN) out.push('given')
  const knownSex = (g: string | undefined) => g === 'female' || g === 'male'
  if (knownSex(identity.gender) && knownSex(patient.gender) && identity.gender !== patient.gender) {
    out.push('gender')
  }
  if (identity.birthDate && patient.birthDate) {
    const exact = patient.birthDatePrecision === 'day'
    const differs = exact
      ? identity.birthDate !== patient.birthDate
      : identity.birthDate.slice(0, 4) !== patient.birthDate.slice(0, 4)
    if (differs) out.push('birthDate')
  }
  return out
}
