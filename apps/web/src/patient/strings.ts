/**
 * Patient locale only (stored choice, else deployment default) — never clinical app strings.
 */
import {
  getActiveLocale,
  getIntlLocaleTag,
  readStoredLocale,
  setActiveLocale,
} from '@kenelafia/i18n/locale'
import { patientFr, type PatientStrings } from '@kenelafia/i18n/patient/fr'
import { patientEn } from '@kenelafia/i18n/patient/en'

setActiveLocale(readStoredLocale())
if (typeof document !== 'undefined') document.documentElement.lang = getActiveLocale()

export const P: PatientStrings = getActiveLocale() === 'en' ? patientEn : patientFr

export { fmt } from '@kenelafia/i18n/fmt'
export { getIntlLocaleTag }
