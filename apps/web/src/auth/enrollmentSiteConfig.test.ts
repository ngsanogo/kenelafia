import { describe, expect, it } from 'vitest'
import { siteFieldsFromServerConfig } from './enrollment'
import type { SiteConfig } from '@kenelafia/api-contract'

/**
 * Pins `siteFieldsFromServerConfig`: it takes only the fields the server carries, so a site with
 * an empty server blob keeps its local values instead of being wiped.
 */
describe('siteFieldsFromServerConfig', () => {
  it('takes only the fields the server actually carries — an empty config touches nothing', () => {
    expect(siteFieldsFromServerConfig({})).toEqual({})
  })

  it('tolerates a missing config from an older/malformed server (never crashes the login)', () => {
    expect(siteFieldsFromServerConfig(undefined)).toEqual({})
  })

  it('maps every wire field to its singleton field, renaming enabledProgrammes → enabledPrograms', () => {
    const config: SiteConfig = {
      cpnSchedule: 'WHO8',
      termDays: 287,
      enabledProgrammes: ['cpn', 'malaria'],
      moduleFlags: { billing: true },
      address: '12 rue',
      city: 'Demo city',
      phone: '+223',
      defaultLocale: 'en',
    }
    expect(siteFieldsFromServerConfig(config)).toEqual({
      cpnSchedule: 'WHO8',
      termDays: 287,
      enabledPrograms: ['cpn', 'malaria'],
      moduleFlags: { billing: true },
      address: '12 rue',
      city: 'Demo city',
      phone: '+223',
      defaultLocale: 'en',
    })
  })

  it('a partial server config leaves the untouched fields absent (caller keeps local/defaults)', () => {
    const merged = siteFieldsFromServerConfig({ moduleFlags: { imaging: true } })
    expect(merged).toEqual({ moduleFlags: { imaging: true } })
    expect('cpnSchedule' in merged).toBe(false)
    expect('enabledPrograms' in merged).toBe(false)
  })

  it('an explicitly empty programmes list IS taken (a deliberate "no programmes", distinct from absent)', () => {
    const merged = siteFieldsFromServerConfig({ enabledProgrammes: [] })
    expect(merged.enabledPrograms).toEqual([])
  })
})
