import { describe, expect, it } from 'vitest'
import {
  ENTITY_KIND_MODULE,
  CONSULTATION_PRACTICE_FLAGS,
  PILOT_PRACTICE_FLAGS,
  MODULE_IDS,
  SELLABLE_MODULE_IDS,
  SYNCABLE_ENTITY_KINDS,
  moduleContextFromConfig,
  moduleDependencyField,
  moduleDisabledReason,
  permissionsOfModulesOff,
  parseSellableModuleOverrides,
  resolveModuleFlags,
  type EntityKind,
} from './index.js'

describe('resolveModuleFlags', () => {
  it('keeps the historical consultation practice when the site was never made explicit', () => {
    const flags = resolveModuleFlags({})
    for (const id of MODULE_IDS) {
      const expected = id === 'patients' || CONSULTATION_PRACTICE_FLAGS[id] === true
      expect(flags[id], id).toBe(expected)
    }
    expect(flags.pharmacy).toBe(false)
  })

  it('a new facility starts as the pilot practice, without the patient account or a frozen module', () => {
    expect(PILOT_PRACTICE_FLAGS).toEqual({
      record: true,
      agenda: true,
      prescription: true,
      reports: true,
      billing: true,
    })
    for (const id of ['portal', 'pharmacy', 'imaging', 'analytics', 'research'] as const) {
      expect(PILOT_PRACTICE_FLAGS[id]).not.toBe(true)
    }
  })

  it('an explicit site runs only what was turned on, and the file follows the dossier or the agenda', () => {
    const hospital = resolveModuleFlags({
      moduleEntitlements: 'explicit',
      moduleFlags: { record: true, prescription: true, reports: true },
    })
    expect(hospital.record).toBe(true)
    expect(hospital.patients).toBe(true)
    expect(hospital.prescription).toBe(true)
    expect(hospital.agenda).toBe(false)
    expect(hospital.portal).toBe(false)
    expect(hospital.billing).toBe(false)

    const clinic = resolveModuleFlags({
      moduleEntitlements: 'explicit',
      moduleFlags: { agenda: true, portal: true },
    })
    expect(clinic.agenda).toBe(true)
    expect(clinic.portal).toBe(true)
    expect(clinic.patients).toBe(true)
    expect(clinic.record).toBe(false)
    expect(clinic.prescription).toBe(false)
  })

  it('drops a clinical module whose dossier is off, and a portal with nothing to show', () => {
    const flags = resolveModuleFlags({
      moduleEntitlements: 'explicit',
      moduleFlags: { pharmacy: true, portal: true },
    })
    expect(flags.pharmacy).toBe(false)
    expect(flags.portal).toBe(false)
    expect(flags.patients).toBe(false)
  })

  it('reads the mode from a stored config and ignores a derived id stored by hand', () => {
    const ctx = moduleContextFromConfig({
      moduleEntitlements: 'explicit',
      moduleFlags: { agenda: true, patients: true, notAModule: true },
    })
    expect(ctx.moduleEntitlements).toBe('explicit')
    expect(ctx.moduleFlags).toEqual({ agenda: true, patients: true })
    expect(resolveModuleFlags(ctx).patients).toBe(true)
    expect(resolveModuleFlags(ctx).record).toBe(false)
  })
})

describe('ENTITY_KIND_MODULE + moduleDisabledReason', () => {
  it('maps every EntityKind (compile-time Record + runtime presence)', () => {
    const kinds = Object.keys(ENTITY_KIND_MODULE) as EntityKind[]
    expect(kinds.length).toBeGreaterThan(20)
    for (const kind of kinds) {
      const mod = ENTITY_KIND_MODULE[kind]
      expect(mod === null || MODULE_IDS.includes(mod), `${kind} → ${String(mod)}`).toBe(true)
    }
  })

  it('the chart is record; the nominative file stays patients', () => {
    expect(ENTITY_KIND_MODULE.Patient).toBe('patients')
    expect(ENTITY_KIND_MODULE.Encounter).toBe('record')
    expect(ENTITY_KIND_MODULE.Observation).toBe('record')
  })

  it('every syncable kind is either ungated or owned by a real module', () => {
    for (const kind of SYNCABLE_ENTITY_KINDS) {
      const mod = ENTITY_KIND_MODULE[kind]
      expect(mod === null || MODULE_IDS.includes(mod), `${kind} missing from ENTITY_KIND_MODULE`).toBe(
        true,
      )
    }
  })

  it('refuses a chart write on an agenda-only site and a pharmacy write until it is entitled', () => {
    const clinic = resolveModuleFlags({
      moduleEntitlements: 'explicit',
      moduleFlags: { agenda: true, portal: true },
    })
    expect(moduleDisabledReason('Patient', clinic)).toBeNull()
    expect(moduleDisabledReason('Appointment', clinic)).toBeNull()
    expect(moduleDisabledReason('Encounter', clinic)).toBe('module_disabled')
    expect(moduleDisabledReason('User', clinic)).toBeNull()

    const legacy = resolveModuleFlags({})
    expect(moduleDisabledReason('Encounter', legacy)).toBeNull()
    expect(moduleDisabledReason('ImagingOrder', legacy)).toBe('module_disabled')
    const entitled = resolveModuleFlags({ moduleFlags: { imaging: true } })
    expect(moduleDisabledReason('ImagingOrder', entitled)).toBeNull()
  })

  it('sabotage oracle: disarming the flag check would green a disabled-module write', () => {
    const base = resolveModuleFlags({})
    expect(moduleDisabledReason('ImagingOrder', base)).toBe('module_disabled')
    const broken = (_kind: EntityKind) => null
    expect(broken('ImagingOrder')).toBeNull()
  })
})

describe('SELLABLE_MODULE_IDS / parseSellableModuleOverrides', () => {
  it('lists every module the operator can tick, and not the derived file', () => {
    expect(SELLABLE_MODULE_IDS).not.toContain('patients')
    expect(SELLABLE_MODULE_IDS).toContain('record')
    expect(SELLABLE_MODULE_IDS).toContain('agenda')
    expect(SELLABLE_MODULE_IDS).toContain('portal')
  })

  it('refuses an unknown id, a derived id, and a clinical option without the dossier', () => {
    expect(parseSellableModuleOverrides({ laboratory: true }).ok).toBe(false)
    expect(parseSellableModuleOverrides({ patients: true }).ok).toBe(false)
    expect(moduleDependencyField({ prescription: true })).toBe('moduleFlags.prescription')
    expect(parseSellableModuleOverrides({ prescription: true }).ok).toBe(false)
    const parsed = parseSellableModuleOverrides({
      record: true,
      prescription: true,
      pharmacy: true,
      imaging: false,
    })
    expect(parsed).toEqual({ ok: true, value: { record: true, prescription: true, pharmacy: true } })
  })

  it('refuses a set with no module in it', () => {
    expect(moduleDependencyField({})).toBe('moduleFlags')
    expect(parseSellableModuleOverrides({})).toEqual({ ok: false, field: 'moduleFlags' })
    expect(parseSellableModuleOverrides({ record: false })).toEqual({ ok: false, field: 'moduleFlags' })
    expect(parseSellableModuleOverrides(undefined)).toEqual({ ok: false, field: 'moduleFlags' })
  })

  it('accepts an agenda and a portal with no dossier', () => {
    expect(parseSellableModuleOverrides({ agenda: true, portal: true })).toEqual({
      ok: true,
      value: { agenda: true, portal: true },
    })
  })
})

describe('permissionsOfModulesOff', () => {
  it('takes nothing from the consultation practice but what its options would add', () => {
    expect(permissionsOfModulesOff(resolveModuleFlags({})).sort()).toEqual([
      'imaging:report',
      'imaging:write',
      'pharmacy:write',
      'research:export',
      'research:export-real-dates',
      'research:read',
      'research:reidentify',
    ])
  })

  it('leaves an agenda-only facility its patient file and its appointments, and no clinical act', () => {
    const off = permissionsOfModulesOff(
      resolveModuleFlags({ moduleEntitlements: 'explicit', moduleFlags: { agenda: true } }),
    )
    expect(off).toEqual(
      expect.arrayContaining([
        'clinical:read',
        'clinical:write',
        'prescription:write',
        'billing:manage',
      ]),
    )
    expect(off).not.toContain('patient:write')
    expect(off).not.toContain('appointment:write')
    expect(off).not.toContain('settings:write')
  })
})
