// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  accountHref,
  clinicalRootHref,
  isAccountPath,
  isPlatformPath,
  migrateLegacyProHash,
  parseProPath,
  platformHref,
  workspacePath,
} from './proRoute'

describe('parseProPath', () => {
  it('reads doors and shell screens under /pro/', () => {
    expect(parseProPath('/pro')).toEqual({ door: 'shell', tab: null })
    expect(parseProPath('/pro/')).toEqual({ door: 'shell', tab: null })
    expect(parseProPath('/pro/compte')).toEqual({ door: 'compte' })
    expect(parseProPath('/pro/compte/')).toEqual({ door: 'compte' })
    expect(parseProPath('/pro/platform')).toEqual({ door: 'platform' })
    expect(parseProPath('/pro/home')).toEqual({ door: 'shell', tab: 'home' })
    expect(parseProPath('/pro/settings')).toEqual({ door: 'shell', tab: 'settings' })
  })

  it('refuses patient paths, nested segments, and junk', () => {
    for (const path of [
      '/',
      '/rdv/x',
      '/compte',
      '/pro/home/extra',
      '/pro/Patients',
      '/pro/patients/abc',
    ]) {
      expect(parseProPath(path), path).toBeNull()
    }
  })
})

describe('href builders', () => {
  it('names the doors and a shell screen', () => {
    expect(accountHref()).toBe('/pro/compte')
    expect(platformHref()).toBe('/pro/platform')
    expect(clinicalRootHref()).toBe('/pro/')
    expect(workspacePath('agenda')).toBe('/pro/agenda')
  })

  it('refuses to put a door behind workspacePath', () => {
    expect(() => workspacePath('compte')).toThrow(/door/)
    expect(() => workspacePath('platform')).toThrow(/door/)
  })
})

describe('isAccountPath / isPlatformPath', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('reads the current pathname', () => {
    window.history.replaceState(null, '', '/pro/compte')
    expect(isAccountPath()).toBe(true)
    expect(isPlatformPath()).toBe(false)
    window.history.replaceState(null, '', '/pro/platform')
    expect(isPlatformPath()).toBe(true)
    expect(isAccountPath()).toBe(false)
  })
})

describe('migrateLegacyProHash', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('sends an old booking hash to the patient path', () => {
    expect(migrateLegacyProHash('#/rdv/demo-cdb', '/pro/')).toBe('/rdv/demo-cdb')
  })

  it('rewrites a clinical hash to a path under /pro/', () => {
    window.history.replaceState(null, '', '/pro/')
    expect(migrateLegacyProHash('#/compte', '/pro/')).toBeNull()
    expect(window.location.pathname).toBe('/pro/compte')
    expect(window.location.hash).toBe('')
  })

  it('rewrites a shell hash on /pro/', () => {
    window.history.replaceState(null, '', '/pro/')
    expect(migrateLegacyProHash('#/settings', '/pro/')).toBeNull()
    expect(window.location.pathname).toBe('/pro/settings')
  })

  it('leaves the patient document for /pro/ when the hash names a clinical door', () => {
    expect(migrateLegacyProHash('#/compte', '/')).toBe('/pro/compte')
  })
})
