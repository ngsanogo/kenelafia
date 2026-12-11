// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { applyThemePreference, readThemePreference, writeThemePreference } from './themePreference'

afterEach(() => {
  localStorage.clear()
  document.documentElement.classList.remove('dark', 'light')
  document.documentElement.style.colorScheme = ''
})

describe('themePreference', () => {
  it('defaults to light so clinical doors match the public home', () => {
    expect(readThemePreference()).toBe('light')
    applyThemePreference()
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    writeThemePreference('dark')
    expect(readThemePreference()).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })

  it('still honours an explicit system choice', () => {
    localStorage.setItem('kenelafia:color-scheme', 'system')
    expect(readThemePreference()).toBe('system')
  })

  it('applies light without depending on the media query', () => {
    applyThemePreference('light')
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })
})
