import type { Patient } from './entities'
import { nationalPhone, normalizeName, phoneticKeyFr, phoneticTokens } from '@kenelafia/core/phonetics'

/**
 * Derived Patient fields — recomputed on every write from entered fields; never set manually.
 */
export type PatientDerived = Pick<
  Patient,
  'familyNormalized' | 'givenNormalized' | 'familyPhonetic' | 'birthYear'
> & { phoneDigits: string | undefined; phoneticTokens: string[] }

type PatientSource = Pick<Patient, 'family' | 'given' | 'birthDate'> & { phone?: string }

export function derivePatientFields(p: PatientSource): PatientDerived {
  const digits = p.phone ? nationalPhone(p.phone) : ''
  // Always return phoneDigits (undefined if none) so merge clears a stale phone.
  return {
    familyNormalized: normalizeName(p.family),
    givenNormalized: normalizeName(p.given.join(' ')),
    familyPhonetic: phoneticKeyFr(p.family),
    // One key per family-name token (particles / compounds).
    phoneticTokens: phoneticTokens(p.family),
    birthYear: birthYearOf(p.birthDate),
    phoneDigits: digits ? digits : undefined,
  }
}

function birthYearOf(birthDate: string): number | undefined {
  const year = Number.parseInt(birthDate.slice(0, 4), 10)
  return Number.isFinite(year) ? year : undefined
}
