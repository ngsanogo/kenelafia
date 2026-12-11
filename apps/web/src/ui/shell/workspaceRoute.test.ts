import { describe, expect, it } from 'vitest'
import { tabFromPath, workspaceHref } from './workspaceRoute'

describe('the clinical shell’s address', () => {
  const available = ['home', 'account', 'settings', 'agenda', 'patients'] as const

  it('names a screen by its id, and reads it back', () => {
    expect(workspaceHref('agenda')).toBe('/pro/agenda')
    expect(tabFromPath('/pro/agenda', available)).toBe('agenda')
    expect(tabFromPath('/pro/settings/', available)).toBe('settings')
  })

  it('names no screen for another door, a screen this person cannot open, or anything else', () => {
    for (const path of [
      '/',
      '/pro',
      '/pro/',
      '/pro/compte',
      '/pro/platform',
      '/rdv/demo',
      '/pro/billing',
      '/pro/patients/abc',
    ]) {
      expect(tabFromPath(path, available), path).toBeNull()
    }
  })
})
