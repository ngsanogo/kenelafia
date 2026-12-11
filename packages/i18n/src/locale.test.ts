// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  configuredDefaultLocale,
  FACILITY_LOCALE_SESSION_KEY,
  FALLBACK_LOCALE,
  LOCALE_IDS,
  LOCALE_STORAGE_KEY,
  getIntlLocaleTag,
  getWeekdayLetters,
  isLocaleId,
  readStoredLocale,
  setActiveLocale,
  syncFacilityLocaleSession,
  writeStoredLocale,
} from './locale'

function setRuntimeConfig(defaultLocale: unknown): void {
  ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = { defaultLocale }
}

describe('locale', () => {
  afterEach(() => {
    localStorage.removeItem(LOCALE_STORAGE_KEY)
    sessionStorage.removeItem(FACILITY_LOCALE_SESSION_KEY)
    delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
    setActiveLocale('fr')
  })

  it('defaults to fr when storage is empty or invalid', () => {
    expect(readStoredLocale()).toBe('fr')
    localStorage.setItem(LOCALE_STORAGE_KEY, 'xx')
    expect(readStoredLocale()).toBe('fr')
  })

  it('takes the deployment default from window.__APP_CONFIG__ (runtime injection)', () => {
    setRuntimeConfig('en')
    expect(configuredDefaultLocale()).toBe('en')
    // A fresh visitor with no stored choice inherits the deployment default.
    expect(readStoredLocale()).toBe('en')
  })

  it('ignores an unsupported deployment default and falls back to the product default', () => {
    setRuntimeConfig('es') // not an embedded locale
    expect(configuredDefaultLocale()).toBe(FALLBACK_LOCALE)
    expect(readStoredLocale()).toBe(FALLBACK_LOCALE)
  })

  it('says once that a configured default is not embedded, instead of falling back silently', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setRuntimeConfig('de')
    expect(configuredDefaultLocale()).toBe(FALLBACK_LOCALE)
    expect(configuredDefaultLocale()).toBe(FALLBACK_LOCALE)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('DEFAULT_LOCALE "de"')
    warn.mockRestore()
  })

  it("lets a user's own choice win over the deployment default", () => {
    setRuntimeConfig('en')
    writeStoredLocale('fr')
    expect(readStoredLocale()).toBe('fr')
  })

  it('applies a facility default via sessionStorage when the user has no choice yet', () => {
    setRuntimeConfig('fr')
    expect(syncFacilityLocaleSession('en')).toBe(true)
    expect(sessionStorage.getItem(FACILITY_LOCALE_SESSION_KEY)).toBe('en')
    expect(readStoredLocale()).toBe('en')
    // User choice still wins.
    writeStoredLocale('fr')
    expect(syncFacilityLocaleSession('en')).toBe(false)
    expect(readStoredLocale()).toBe('fr')
  })

  /**
   * A facility that CLEARS its default locale must not leave the previous one stuck in the tab.
   * `syncFacilityLocaleSession` therefore removes the session override on an absent or unsupported
   * value, and reports whether the caller has to reload — true only when the active bundle no
   * longer matches what the deployment now says it should be.
   */
  it('drops a stale facility override when the site stops declaring a locale', () => {
    sessionStorage.setItem(FACILITY_LOCALE_SESSION_KEY, 'en')
    setActiveLocale('en')
    expect(syncFacilityLocaleSession(undefined)).toBe(true)
    expect(sessionStorage.getItem(FACILITY_LOCALE_SESSION_KEY)).toBeNull()

    // Unsupported value: same clearing, and no reload asked for when the active bundle already
    // matches the deployment default.
    sessionStorage.setItem(FACILITY_LOCALE_SESSION_KEY, 'en')
    setActiveLocale('fr')
    expect(syncFacilityLocaleSession('xx')).toBe(false)
    expect(sessionStorage.getItem(FACILITY_LOCALE_SESSION_KEY)).toBeNull()

    // Nothing was overridden in the first place — nothing to clear, nothing to reload.
    expect(syncFacilityLocaleSession(undefined)).toBe(false)
  })

  /**
   * A runtime with no Web Storage at all — a worker, a locked-down webview, a server-side import.
   * `locale.ts` guards every storage access for that case; stated explicitly here rather than
   * relying on the test runtime happening to lack `sessionStorage`.
   */
  it('falls back to the deployment default when the runtime has no Web Storage', () => {
    vi.stubGlobal('localStorage', undefined)
    vi.stubGlobal('sessionStorage', undefined)
    try {
      setRuntimeConfig('en')
      expect(readStoredLocale()).toBe('en')
      // Nothing to write a facility default into, so nothing changes and no reload is asked for.
      expect(syncFacilityLocaleSession('fr')).toBe(false)
      expect(readStoredLocale()).toBe('en')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('persists and reads supported locale ids', () => {
    writeStoredLocale('en')
    expect(readStoredLocale()).toBe('en')
    expect(isLocaleId('en')).toBe(true)
    expect(isLocaleId('de')).toBe(false)
    expect(LOCALE_IDS).toEqual(['fr', 'en'])
  })

  it('maps active locale to Intl BCP 47 tags', () => {
    setActiveLocale('fr')
    expect(getIntlLocaleTag()).toBe('fr-FR')
    setActiveLocale('en')
    expect(getIntlLocaleTag()).toBe('en-GB')
  })

  it('returns seven weekday letters starting Monday', () => {
    setActiveLocale('fr')
    expect(getWeekdayLetters()).toHaveLength(7)
    expect(getWeekdayLetters()[0]).toMatch(/L|M/)
    setActiveLocale('en')
    expect(getWeekdayLetters()[0]).toBe('M')
  })
})
