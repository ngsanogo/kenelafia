/** Specialty codes for the public page and directory (labels live in `packages/i18n`). */
export const SPECIALTIES = [
  'general-practice',
  'pediatrics',
  'obstetrics-gynecology',
  'midwifery',
  'nursing',
  'internal-medicine',
  'cardiology',
  'dermatology',
  'ophthalmology',
  'ent',
  'dentistry',
  'mental-health',
  'physiotherapy',
  'nutrition',
] as const

export type Specialty = (typeof SPECIALTIES)[number]

export function isSpecialty(value: unknown): value is Specialty {
  return typeof value === 'string' && (SPECIALTIES as readonly string[]).includes(value)
}
