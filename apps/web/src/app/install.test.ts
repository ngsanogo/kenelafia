// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { isAppInstalled, isIosSafari } from './install'

/**
 * jsdom provides `window`/`navigator` but not `window.matchMedia`, `navigator.standalone`, or
 * writable `userAgent`/`platform`/`maxTouchPoints` (getters on `Navigator.prototype`). Each test
 * shadows the prototype getter with an own property; `afterEach` restores it so cases stay
 * independent. Overriding on `window.navigator` also reaches the bare `navigator` reads in the
 * source (same object in this jsdom setup).
 */
const restorers: (() => void)[] = []

function override(target: object, prop: string, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(target, prop)
  Object.defineProperty(target, prop, { configurable: true, value })
  restorers.push(() => {
    if (original) {
      Object.defineProperty(target, prop, original)
    } else {
      delete (target as Record<string, unknown>)[prop]
    }
  })
}

/** Stub `window.matchMedia` so only `(display-mode: <installedMode>)` reports a match. */
function stubMatchMediaMatching(installedMode: string): void {
  override(window, 'matchMedia', (query: string) => ({
    media: query,
    matches: query === `(display-mode: ${installedMode})`,
  }))
}

/** Stub `window.matchMedia` so no query ever matches (present but always a miss). */
function stubMatchMediaNever(): void {
  override(window, 'matchMedia', (query: string) => ({ media: query, matches: false }))
}

function setNavigator(fields: { userAgent?: string; platform?: string; maxTouchPoints?: number }): void {
  if (fields.userAgent !== undefined) override(window.navigator, 'userAgent', fields.userAgent)
  if (fields.platform !== undefined) override(window.navigator, 'platform', fields.platform)
  if (fields.maxTouchPoints !== undefined)
    override(window.navigator, 'maxTouchPoints', fields.maxTouchPoints)
}

afterEach(() => {
  while (restorers.length > 0) restorers.pop()?.()
})

describe('isAppInstalled', () => {
  it('returns true when the display-mode media query reports standalone', () => {
    stubMatchMediaMatching('standalone')
    expect(isAppInstalled()).toBe(true)
  })

  it('returns true when the display-mode media query reports minimal-ui', () => {
    stubMatchMediaMatching('minimal-ui')
    expect(isAppInstalled()).toBe(true)
  })

  it('returns true when the display-mode media query reports window-controls-overlay', () => {
    stubMatchMediaMatching('window-controls-overlay')
    expect(isAppInstalled()).toBe(true)
  })

  it('returns true when navigator.standalone is true even if no display-mode matches', () => {
    stubMatchMediaNever()
    override(window.navigator, 'standalone', true)
    expect(isAppInstalled()).toBe(true)
  })

  it('returns false when no installed display-mode matches and navigator.standalone is undefined', () => {
    stubMatchMediaNever()
    // jsdom navigator has no `standalone` own property, so the source reads undefined.
    expect((window.navigator as unknown as { standalone?: boolean }).standalone).toBeUndefined()
    expect(isAppInstalled()).toBe(false)
  })

  it('returns false when only a non-installed display-mode (browser) matches', () => {
    // Guards the membership check: a match on a mode outside the installed set must not count.
    stubMatchMediaMatching('browser')
    expect(isAppInstalled()).toBe(false)
  })
})

describe('isIosSafari', () => {
  it('returns true for an iPhone Safari user agent', () => {
    setNavigator({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    })
    expect(isIosSafari()).toBe(true)
  })

  it('returns true for iPadOS masquerading as Mac (MacIntel + touch + Safari)', () => {
    setNavigator({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 2,
    })
    expect(isIosSafari()).toBe(true)
  })

  it('returns false for Chrome on iOS (CriOS user agent)', () => {
    setNavigator({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.0.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
    })
    expect(isIosSafari()).toBe(false)
  })

  it('returns false for a desktop Chrome user agent', () => {
    setNavigator({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 0,
    })
    expect(isIosSafari()).toBe(false)
  })
})
