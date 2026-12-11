// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { directoryReturnHref, rememberDirectorySearch } from './navMemory'

afterEach(() => {
  sessionStorage.clear()
})

describe('directory return memory', () => {
  it('opens the last search, and falls back to the bare directory', () => {
    expect(directoryReturnHref()).toBe('/annuaire')
    rememberDirectorySearch({ city: 'Bamako', specialty: 'general-practice' })
    expect(directoryReturnHref()).toBe('/annuaire?ville=Bamako&specialite=general-practice')
  })
})
