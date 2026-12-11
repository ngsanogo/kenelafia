/**
 * Locale SSOT (embedded bundles, offline-first). Reload on change so `S` bindings refresh.
 * Fresh visitor precedence: facility session → deploy config → `VITE_DEFAULT_LOCALE` →
 * {@link FALLBACK_LOCALE}. Explicit Account → Language choice always wins.
 */

export const LOCALE_STORAGE_KEY = 'kenelafia.locale'
/** Per-tab facility default while a workstation DB is open (not a user choice). */
export const FACILITY_LOCALE_SESSION_KEY = 'kenelafia.facilityLocale'

/** Supported UI locales (embedded at build time). */
export const LOCALE_IDS = ['fr', 'en'] as const
export type LocaleId = (typeof LOCALE_IDS)[number]

export interface LocaleMeta {
  id: LocaleId
  /** BCP 47 tag for Intl formatters. */
  intlTag: string
  /** UI label in the locale itself (language picker). */
  label: string
  /** Monday = 1 (ISO) — used by calendar grids. */
  weekStartsOn: 1 | 0
}

export const LOCALE_META: Record<LocaleId, LocaleMeta> = {
  fr: { id: 'fr', intlTag: 'fr-FR', label: 'Français', weekStartsOn: 1 },
  en: { id: 'en', intlTag: 'en-GB', label: 'English', weekStartsOn: 1 },
}

export function isLocaleId(v: string): v is LocaleId {
  return (LOCALE_IDS as readonly string[]).includes(v)
}

/** Last-resort default when nothing else is configured (not a country — jurisdiction-neutral). */
export const FALLBACK_LOCALE: LocaleId = 'fr'

const warnedUnsupported = new Set<string>()

/** Warn once when a configured default is not an embedded locale; app still starts on a fallback. */
function warnUnsupported(source: string, value: string): void {
  const key = `${source}=${value}`
  if (warnedUnsupported.has(key)) return
  warnedUnsupported.add(key)
  // eslint-disable-next-line no-console -- a deployment setting, never patient data
  console.warn(
    `[i18n] ${source} "${value}" is not an embedded locale (${LOCALE_IDS.join(', ')}); ignoring it.`,
  )
}

/**
 * Deploy / build default (no facility, no user choice).
 */
export function configuredDefaultLocale(): LocaleId {
  const runtime = (globalThis as { __APP_CONFIG__?: { defaultLocale?: unknown } }).__APP_CONFIG__
    ?.defaultLocale
  if (typeof runtime === 'string' && isLocaleId(runtime)) return runtime
  if (typeof runtime === 'string' && runtime) warnUnsupported('DEFAULT_LOCALE', runtime)
  const build = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_DEFAULT_LOCALE
  if (typeof build === 'string' && isLocaleId(build)) return build
  if (typeof build === 'string' && build) warnUnsupported('VITE_DEFAULT_LOCALE', build)
  return FALLBACK_LOCALE
}

function readFacilitySessionLocale(): LocaleId | null {
  if (typeof sessionStorage === 'undefined') return null
  const raw = sessionStorage.getItem(FACILITY_LOCALE_SESSION_KEY)
  return raw && isLocaleId(raw) ? raw : null
}

export function readStoredLocale(): LocaleId {
  if (typeof localStorage !== 'undefined') {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY)
    if (raw && isLocaleId(raw)) return raw
  }
  const facility = readFacilitySessionLocale()
  if (facility) return facility
  return configuredDefaultLocale()
}

export function writeStoredLocale(id: LocaleId): void {
  localStorage.setItem(LOCALE_STORAGE_KEY, id)
}

/**
 * Align session facility default with `SiteSingleton.defaultLocale`.
 * @returns true when the caller should reload so `S` picks up the new bundle.
 */
export function syncFacilityLocaleSession(siteLocale: string | undefined): boolean {
  if (typeof sessionStorage === 'undefined') return false
  // Explicit user choice always wins — clear any facility session override.
  if (typeof localStorage !== 'undefined' && localStorage.getItem(LOCALE_STORAGE_KEY)) {
    sessionStorage.removeItem(FACILITY_LOCALE_SESSION_KEY)
    return false
  }
  if (!siteLocale || !isLocaleId(siteLocale)) {
    const had = sessionStorage.getItem(FACILITY_LOCALE_SESSION_KEY)
    sessionStorage.removeItem(FACILITY_LOCALE_SESSION_KEY)
    return Boolean(had) && getActiveLocale() !== configuredDefaultLocale()
  }
  const prev = sessionStorage.getItem(FACILITY_LOCALE_SESSION_KEY)
  sessionStorage.setItem(FACILITY_LOCALE_SESSION_KEY, siteLocale)
  return prev !== siteLocale || getActiveLocale() !== siteLocale
}

let activeLocale: LocaleId = readStoredLocale()

/** Active locale for this page load (set once at bootstrap). */
export function getActiveLocale(): LocaleId {
  return activeLocale
}

export function setActiveLocale(id: LocaleId): void {
  activeLocale = id
}

export function getIntlLocaleTag(): string {
  return LOCALE_META[getActiveLocale()].intlTag
}

/** Narrow weekday letters (Mon–Sun) for mini-calendars. */
export function getWeekdayLetters(): string[] {
  const tag = getIntlLocaleTag()
  const fmt = new Intl.DateTimeFormat(tag, { weekday: 'narrow' })
  // 2026-07-13 is a Monday
  const monday = new Date('2026-07-13T12:00:00')
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday)
    d.setDate(d.getDate() + i)
    const letter = fmt.format(d).replace(/\.$/, '').charAt(0)
    return letter.toUpperCase()
  })
}
