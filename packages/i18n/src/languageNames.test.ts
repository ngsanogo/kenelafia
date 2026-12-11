import { afterEach, describe, expect, it, vi } from 'vitest'
import { languageNameIn } from './languageNames'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('languageNameIn', () => {
  it('names a language the browser cannot, instead of showing its code', () => {
    // What a headless Chromium answered: the bare code.
    // A constructible stand-in (`new Intl.DisplayNames`), answering as that engine did.
    vi.spyOn(Intl, 'DisplayNames').mockImplementation(function () {
      return { of: (code: string) => code } as unknown as Intl.DisplayNames
    })
    expect(languageNameIn('fr', 'mos')).toBe('mooré')
    expect(languageNameIn('fr', 'dyu')).toBe('dioula')
    expect(languageNameIn('en', 'ff')).toBe('Fula')
  })

  it('keeps the browser’s own name when it has one, and the code for a language nobody knows', () => {
    vi.spyOn(Intl, 'DisplayNames').mockImplementation(function () {
      return {
        of: (code: string) => (code === 'bm' ? 'bambara (navigateur)' : code),
      } as unknown as Intl.DisplayNames
    })
    expect(languageNameIn('fr', 'bm')).toBe('bambara (navigateur)')
    expect(languageNameIn('fr', 'xx')).toBe('xx')
  })
})
