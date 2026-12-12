import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SITE_SECURITY,
  InvalidSiteSecurityError,
  parseSiteConfig,
  parseSiteSecuritySettings,
  validateSiteConfigPatch,
  validateSiteSecurityPatch,
} from './facility.js'

describe('parseSiteSecuritySettings', () => {
  it('accepts a complete explicit object', () => {
    expect(parseSiteSecuritySettings({ recoveryKeyEnabled: true, mfaNewDeviceEnabled: false })).toEqual({
      recoveryKeyEnabled: true,
      mfaNewDeviceEnabled: false,
      mfaMandatory: false,
      inactiveAccountDays: 0,
    })
  })

  it('reads a mandate as implying the facility check, and refuses a non-boolean mandate', () => {
    expect(
      parseSiteSecuritySettings({
        recoveryKeyEnabled: true,
        mfaNewDeviceEnabled: false,
        mfaMandatory: true,
      }),
    ).toEqual({
      recoveryKeyEnabled: true,
      mfaNewDeviceEnabled: true,
      mfaMandatory: true,
      inactiveAccountDays: 0,
    })
    expect(() =>
      parseSiteSecuritySettings({
        recoveryKeyEnabled: true,
        mfaNewDeviceEnabled: true,
        mfaMandatory: 'yes',
      }),
    ).toThrow(InvalidSiteSecurityError)
  })

  it('accepts the documented creation baseline', () => {
    expect(parseSiteSecuritySettings(DEFAULT_SITE_SECURITY)).toEqual(DEFAULT_SITE_SECURITY)
  })

  it('reads inactiveAccountDays and refuses a non-integer or out-of-range value', () => {
    expect(
      parseSiteSecuritySettings({
        recoveryKeyEnabled: true,
        mfaNewDeviceEnabled: true,
        inactiveAccountDays: 90,
      }),
    ).toMatchObject({ inactiveAccountDays: 90 })
    expect(() =>
      parseSiteSecuritySettings({
        recoveryKeyEnabled: true,
        mfaNewDeviceEnabled: true,
        inactiveAccountDays: 1.5,
      }),
    ).toThrow(InvalidSiteSecurityError)
    expect(() =>
      parseSiteSecuritySettings({
        recoveryKeyEnabled: true,
        mfaNewDeviceEnabled: true,
        inactiveAccountDays: -1,
      }),
    ).toThrow(InvalidSiteSecurityError)
  })

  it('refuses null / missing / non-object (fail-closed)', () => {
    expect(() => parseSiteSecuritySettings(null)).toThrow(InvalidSiteSecurityError)
    expect(() => parseSiteSecuritySettings(undefined)).toThrow(InvalidSiteSecurityError)
    expect(() => parseSiteSecuritySettings('nope')).toThrow(InvalidSiteSecurityError)
  })

  it('refuses partial objects that would invent "MFA off"', () => {
    expect(() => parseSiteSecuritySettings({})).toThrow(InvalidSiteSecurityError)
    expect(() => parseSiteSecuritySettings({ recoveryKeyEnabled: true })).toThrow(
      InvalidSiteSecurityError,
    )
    expect(() =>
      parseSiteSecuritySettings({ recoveryKeyEnabled: 'yes', mfaNewDeviceEnabled: false }),
    ).toThrow(InvalidSiteSecurityError)
  })
})

describe('validateSiteSecurityPatch (strict write boundary — login-brick guard)', () => {
  it('accepts optional booleans, returning the patch verbatim', () => {
    expect(validateSiteSecurityPatch({ recoveryKeyEnabled: true, mfaNewDeviceEnabled: false })).toEqual({
      ok: true,
      patch: { recoveryKeyEnabled: true, mfaNewDeviceEnabled: false },
    })
    expect(validateSiteSecurityPatch({})).toEqual({ ok: true, patch: {} })
    expect(validateSiteSecurityPatch({ recoveryKeyEnabled: true })).toEqual({
      ok: true,
      patch: { recoveryKeyEnabled: true },
    })
  })

  it('rejects a non-boolean value naming the field (the "yes" that bricked login)', () => {
    expect(validateSiteSecurityPatch({ recoveryKeyEnabled: 'yes' })).toEqual({
      ok: false,
      field: 'recoveryKeyEnabled',
    })
    // A string "true" must NOT slip past the MFA guard (`=== true`) either.
    expect(validateSiteSecurityPatch({ mfaNewDeviceEnabled: 'true' })).toEqual({
      ok: false,
      field: 'mfaNewDeviceEnabled',
    })
  })

  it('rejects an unknown key and a non-object body (fail-closed)', () => {
    expect(validateSiteSecurityPatch({ recoveryKeyEnabled: true, extra: false })).toEqual({
      ok: false,
      field: 'extra',
    })
    expect(validateSiteSecurityPatch(null)).toEqual({ ok: false, field: 'body' })
    expect(validateSiteSecurityPatch([])).toEqual({ ok: false, field: 'body' })
  })

  it('accepts inactiveAccountDays as an integer 0..3650', () => {
    expect(validateSiteSecurityPatch({ inactiveAccountDays: 90 })).toEqual({
      ok: true,
      patch: { inactiveAccountDays: 90 },
    })
    expect(validateSiteSecurityPatch({ inactiveAccountDays: 0 })).toEqual({
      ok: true,
      patch: { inactiveAccountDays: 0 },
    })
    expect(validateSiteSecurityPatch({ inactiveAccountDays: 1.5 })).toEqual({
      ok: false,
      field: 'inactiveAccountDays',
    })
  })
})

/**
 * Site configuration validators. `validateSiteConfigPatch` is the FAIL-CLOSED write
 * boundary — a bad field rejects the whole patch naming it; `parseSiteConfig` is the LENIENT read —
 * a bad field is dropped so one stray key cannot brick every login.
 */
describe('validateSiteConfigPatch (strict write boundary)', () => {
  it('accepts every facility-writable SiteConfig field, returning the patch verbatim', () => {
    const patch = {
      cpnSchedule: 'WHO8',
      termDays: 287,
      enabledProgrammes: ['cpn', 'malaria'],
      address: '12 rue',
      city: 'Demo city',
      phone: '+223',
      defaultLocale: 'en',
    }
    // Compare the whole result (no conditional expect): a valid patch is returned unchanged.
    expect(validateSiteConfigPatch(patch)).toEqual({ ok: true, patch })
  })

  it('serves the currency a facility counts in, and never lets the facility change it', () => {
    expect(parseSiteConfig({ currency: 'EUR' })).toEqual({ currency: 'EUR' })
    expect(parseSiteConfig({ currency: 'euros' })).toEqual({})
    expect(validateSiteConfigPatch({ currency: 'EUR' })).toEqual({ ok: false, field: 'currency' })
  })

  it('takes the name of the national identity number, short and printable, or none', () => {
    const write = (nationalIdName: unknown) => validateSiteConfigPatch({ nationalIdName }).ok
    expect(write('NNI')).toBe(true)
    expect(write('')).toBe(true)
    expect(write(' NNI')).toBe(false)
    expect(write('N\u0000NI')).toBe(false)
    expect(write('N'.repeat(31))).toBe(false)
    expect(write(7)).toBe(false)
    expect(parseSiteConfig({ nationalIdName: 'NNI' })).toEqual({ nationalIdName: 'NNI' })
  })

  it('refuses moduleFlags on the facility door (operator entitlements only)', () => {
    expect(validateSiteConfigPatch({ moduleFlags: { pharmacy: true } })).toEqual({
      ok: false,
      field: 'moduleFlags',
    })
    expect(validateSiteConfigPatch({ moduleFlags: { agenda: false } })).toEqual({
      ok: false,
      field: 'moduleFlags',
    })
  })

  it('accepts an empty patch (a no-op) and an empty programmes list', () => {
    expect(validateSiteConfigPatch({})).toEqual({ ok: true, patch: {} })
    expect(validateSiteConfigPatch({ enabledProgrammes: [] })).toEqual({
      ok: true,
      patch: { enabledProgrammes: [] },
    })
  })

  it('refuses a non-object body naming "body"', () => {
    expect(validateSiteConfigPatch(null)).toEqual({ ok: false, field: 'body' })
    expect(validateSiteConfigPatch(undefined)).toEqual({ ok: false, field: 'body' })
    expect(validateSiteConfigPatch('nope')).toEqual({ ok: false, field: 'body' })
    expect(validateSiteConfigPatch([1, 2])).toEqual({ ok: false, field: 'body' })
  })

  it('rejects each field with a wrong-typed value, naming it', () => {
    expect(validateSiteConfigPatch({ cpnSchedule: 'FANC5' })).toEqual({
      ok: false,
      field: 'cpnSchedule',
    })
    expect(validateSiteConfigPatch({ termDays: 300 })).toEqual({ ok: false, field: 'termDays' })
    expect(validateSiteConfigPatch({ defaultLocale: 'de' })).toEqual({
      ok: false,
      field: 'defaultLocale',
    })
    expect(validateSiteConfigPatch({ address: 42 })).toEqual({ ok: false, field: 'address' })
    expect(validateSiteConfigPatch({ enabledProgrammes: ['ok', ''] })).toEqual({
      ok: false,
      field: 'enabledProgrammes',
    })
    expect(validateSiteConfigPatch({ enabledProgrammes: 'cpn' })).toEqual({
      ok: false,
      field: 'enabledProgrammes',
    })
  })

  it('rejects an unknown key outright (whitelist, not passthrough)', () => {
    expect(validateSiteConfigPatch({ somethingElse: 1 })).toEqual({ ok: false, field: 'somethingElse' })
  })

  it('moduleFlags: any value is refused on the facility write door', () => {
    expect(validateSiteConfigPatch({ moduleFlags: [] })).toEqual({ ok: false, field: 'moduleFlags' })
    expect(validateSiteConfigPatch({ moduleFlags: { pharmacy: true } })).toEqual({
      ok: false,
      field: 'moduleFlags',
    })
    expect(validateSiteConfigPatch({ moduleFlags: { 'not-a-module': true } })).toEqual({
      ok: false,
      field: 'moduleFlags',
    })
  })

  it('dhis2Mapping: accepts a well-formed mapping and its partial/empty shapes (#364)', () => {
    const full = {
      dhis2Mapping: { orgUnit: 'OU1', dataSet: 'DS1', elementMap: { cpn_total: 'abc', dx_O16: 'def' } },
    }
    expect(validateSiteConfigPatch(full)).toEqual({ ok: true, patch: full })
    expect(validateSiteConfigPatch({ dhis2Mapping: {} })).toEqual({
      ok: true,
      patch: { dhis2Mapping: {} },
    })
    expect(validateSiteConfigPatch({ dhis2Mapping: { orgUnit: 'OU1' } })).toEqual({
      ok: true,
      patch: { dhis2Mapping: { orgUnit: 'OU1' } },
    })
  })

  it('dhis2Mapping: rejects a bad shape naming the field', () => {
    expect(validateSiteConfigPatch({ dhis2Mapping: [] })).toEqual({ ok: false, field: 'dhis2Mapping' })
    expect(validateSiteConfigPatch({ dhis2Mapping: { orgUnit: 42 } })).toEqual({
      ok: false,
      field: 'dhis2Mapping',
    })
    // An unknown key inside the mapping is refused (whitelist).
    expect(validateSiteConfigPatch({ dhis2Mapping: { somethingElse: 'x' } })).toEqual({
      ok: false,
      field: 'dhis2Mapping',
    })
    // elementMap must be a flat string→string record.
    expect(validateSiteConfigPatch({ dhis2Mapping: { elementMap: { k: 9 } } })).toEqual({
      ok: false,
      field: 'dhis2Mapping',
    })
    expect(validateSiteConfigPatch({ dhis2Mapping: { elementMap: [] } })).toEqual({
      ok: false,
      field: 'dhis2Mapping',
    })
  })

  it('agenda window: accepts a whole-hour pair with start < end, including end = 24 (#370)', () => {
    expect(validateSiteConfigPatch({ agendaStartHour: 6, agendaEndHour: 22 })).toEqual({
      ok: true,
      patch: { agendaStartHour: 6, agendaEndHour: 22 },
    })
    // A window running to midnight is a valid END: the window is [start, end).
    expect(validateSiteConfigPatch({ agendaStartHour: 0, agendaEndHour: 24 })).toEqual({
      ok: true,
      patch: { agendaStartHour: 0, agendaEndHour: 24 },
    })
  })

  it('agenda window: rejects a lone hour, an inverted or empty window, and non-whole hours (#370)', () => {
    // The PAIR rule: one hour without the other could combine with an older stored counterpart
    // into a window nobody asked for.
    expect(validateSiteConfigPatch({ agendaStartHour: 8 })).toEqual({
      ok: false,
      field: 'agendaStartHour',
    })
    expect(validateSiteConfigPatch({ agendaEndHour: 18 })).toEqual({
      ok: false,
      field: 'agendaStartHour',
    })
    expect(validateSiteConfigPatch({ agendaStartHour: 20, agendaEndHour: 7 })).toEqual({
      ok: false,
      field: 'agendaStartHour',
    })
    expect(validateSiteConfigPatch({ agendaStartHour: 9, agendaEndHour: 9 })).toEqual({
      ok: false,
      field: 'agendaStartHour',
    })
    expect(validateSiteConfigPatch({ agendaStartHour: 7.5, agendaEndHour: 20 })).toEqual({
      ok: false,
      field: 'agendaStartHour',
    })
    expect(validateSiteConfigPatch({ agendaStartHour: -1, agendaEndHour: 20 })).toEqual({
      ok: false,
      field: 'agendaStartHour',
    })
    expect(validateSiteConfigPatch({ agendaStartHour: 7, agendaEndHour: 25 })).toEqual({
      ok: false,
      field: 'agendaEndHour',
    })
  })
})

describe('parseSiteConfig (lenient read)', () => {
  it('returns {} for any non-object stored value', () => {
    expect(parseSiteConfig(null)).toEqual({})
    expect(parseSiteConfig('corrupt')).toEqual({})
    expect(parseSiteConfig([1])).toEqual({})
  })

  it('keeps well-typed fields and DROPS malformed or unknown ones (never throws)', () => {
    expect(
      parseSiteConfig({
        cpnSchedule: 'FANC4',
        termDays: 999, // malformed → dropped
        moduleFlags: { billing: true },
        junk: 'x', // unknown → dropped
        defaultLocale: 'fr',
      }),
    ).toEqual({ cpnSchedule: 'FANC4', moduleFlags: { billing: true }, defaultLocale: 'fr' })
  })

  it('drops a moduleFlags map carrying an unknown module id (defense in depth)', () => {
    expect(parseSiteConfig({ moduleFlags: { 'not-a-module': true } })).toEqual({})
  })

  it('keeps a coherent agenda window and drops a lone or inverted one (#370)', () => {
    expect(parseSiteConfig({ agendaStartHour: 6, agendaEndHour: 22 })).toEqual({
      agendaStartHour: 6,
      agendaEndHour: 22,
    })
    // Only reachable by out-of-band tampering — the write boundary refuses these — but serving
    // them would draw a zero- or negative-height grid, so both fields fall away together.
    expect(parseSiteConfig({ agendaStartHour: 8 })).toEqual({})
    expect(parseSiteConfig({ agendaStartHour: 20, agendaEndHour: 7 })).toEqual({})
    expect(parseSiteConfig({ agendaStartHour: 9, agendaEndHour: 9, city: 'Demo city' })).toEqual({
      city: 'Demo city',
    })
  })

  it('keeps a coherent map point and drops a lone coordinate', () => {
    expect(parseSiteConfig({ latitude: 12.6392, longitude: -8.0029 })).toEqual({
      latitude: 12.6392,
      longitude: -8.0029,
    })
    expect(parseSiteConfig({ latitude: 12.6392, city: 'Bamako' })).toEqual({ city: 'Bamako' })
    expect(validateSiteConfigPatch({ latitude: 12.6392, longitude: -8.0029 })).toEqual({
      ok: true,
      patch: { latitude: 12.6392, longitude: -8.0029 },
    })
    expect(validateSiteConfigPatch({ latitude: null, longitude: null })).toEqual({
      ok: true,
      patch: { latitude: null, longitude: null },
    })
    expect(validateSiteConfigPatch({ latitude: 12.6392 })).toEqual({ ok: false, field: 'latitude' })
    expect(validateSiteConfigPatch({ latitude: 100, longitude: 0 })).toEqual({
      ok: false,
      field: 'latitude',
    })
  })
})

describe('SiteConfig: time zone, calling code and booking policy', () => {
  const policy = {
    enabled: true,
    horizonDays: 30,
    minLeadMinutes: 60,
    cancelCutoffHours: 2,
    directoryListed: false,
    paymentMethods: ['cash', 'mobile-money'],
    languages: ['fr', 'bm'],
  }

  it('accepts a known IANA zone, a calling code and a complete policy', () => {
    expect(
      validateSiteConfigPatch({ timeZone: 'Africa/Bamako', callingCode: '+223', booking: policy }),
    ).toEqual({
      ok: true,
      patch: { timeZone: 'Africa/Bamako', callingCode: '+223', booking: policy },
    })
  })

  it('refuses an unknown zone, a calling code without its plus, and a partial policy, naming the field', () => {
    expect(validateSiteConfigPatch({ timeZone: 'Africa/Atlantis' })).toEqual({
      ok: false,
      field: 'timeZone',
    })
    expect(validateSiteConfigPatch({ callingCode: '223' })).toEqual({ ok: false, field: 'callingCode' })
    expect(validateSiteConfigPatch({ booking: { enabled: true } })).toEqual({
      ok: false,
      field: 'booking',
    })
  })

  it('drops a tampered stored policy on read instead of serving it', () => {
    expect(
      parseSiteConfig({ timeZone: 'Africa/Bamako', booking: { ...policy, horizonDays: 9999 } }),
    ).toEqual({ timeZone: 'Africa/Bamako' })
  })
})
