import { bundleFor } from './bundles'
import {
  getActiveLocale,
  readStoredLocale,
  setActiveLocale,
  writeStoredLocale,
  type LocaleId,
} from './locale'
import type { Strings } from './fr'

// Bootstrap active locale before any UI string is read.
setActiveLocale(readStoredLocale())

// Sync <html lang> with the active locale (not the static index.html default).
if (typeof document !== 'undefined') {
  document.documentElement.lang = getActiveLocale()
}

/**
 * Active UI strings for this page load. Locale changes persist to localStorage and
 * trigger a full reload (see `setUiLocale`).
 */
export const S: Strings = bundleFor(getActiveLocale())

export type { Strings, LocaleId }
export { fmt } from './fmt'
export {
  configuredDefaultLocale,
  FACILITY_LOCALE_SESSION_KEY,
  FALLBACK_LOCALE,
  getActiveLocale,
  getIntlLocaleTag,
  getWeekdayLetters,
  isLocaleId,
  LOCALE_IDS,
  LOCALE_META,
  LOCALE_STORAGE_KEY,
  readStoredLocale,
  syncFacilityLocaleSession,
  writeStoredLocale,
  type LocaleMeta,
} from './locale'
export { bundleFor, BUNDLES } from './bundles'

/** Persist locale and reload so all modules pick up the new bundle. */
export function setUiLocale(id: LocaleId): void {
  writeStoredLocale(id)
  window.location.reload()
}
