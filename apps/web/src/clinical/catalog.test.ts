import { describe, expect, it } from 'vitest'
import {
  enabledPrograms,
  getProgram,
  programEncounterCode,
  programIdFromEncounterType,
  defaultEnabledProgramIds,
} from './catalog'

describe('catalog', () => {
  it('defaultEnabledProgramIds includes CPN and vitals', () => {
    const ids = defaultEnabledProgramIds()
    expect(ids).toContain('cpn')
    expect(ids).toContain('vitals')
    expect(ids).not.toContain('pediatrics')
  })

  it('enabledPrograms filters by site', () => {
    const all = enabledPrograms(['cpn', 'malaria'])
    expect(all.map((p) => p.id)).toEqual(['cpn', 'malaria'])
  })

  it('programIdFromEncounterType maps encounter codes', () => {
    expect(programIdFromEncounterType('CPN2')).toBe('cpn')
    expect(programIdFromEncounterType('PALU')).toBe('malaria')
    expect(programIdFromEncounterType('VITALS')).toBe('vitals')
    expect(programIdFromEncounterType('PED')).toBe('pediatrics')
  })

  it('programEncounterCode is stable', () => {
    const cpn = getProgram('cpn')!
    expect(programEncounterCode(cpn)).toBe('CPN')
    const ped = getProgram('pediatrics')!
    expect(programEncounterCode(ped)).toBe('PED')
  })

  it('pediatrics has a dedicated form', () => {
    const ped = getProgram('pediatrics')!
    expect(ped.form.code).toBe('pediatrics')
    expect(ped.form).not.toBe(getProgram('general-medicine')!.form)
  })
})
