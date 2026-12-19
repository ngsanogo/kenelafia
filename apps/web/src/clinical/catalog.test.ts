import { describe, expect, it } from 'vitest'
import { SCHEDULE_FANC4 } from './cpnContent'
import {
  encounterTypeLabel,
  enabledPrograms,
  getProgram,
  programEncounterCode,
  programIdFromEncounterType,
  defaultEnabledProgramIds,
} from './catalog'

describe('encounterTypeLabel — the one name a visit carries', () => {
  it('names a visit by its programme, in the words the chart uses', () => {
    expect(encounterTypeLabel('MG')).toBe('Consultation générale')
    expect(encounterTypeLabel('PALU')).toBe('Paludisme')
    expect(encounterTypeLabel('VITALS')).toBe('Constantes vitales')
    expect(encounterTypeLabel('PED')).toBe('Consultation pédiatrique')
  })

  it('names an antenatal contact by its rank in the facility schedule', () => {
    expect(encounterTypeLabel('CPN2', SCHEDULE_FANC4)).toBe('2e CPN')
    expect(encounterTypeLabel('CPN2')).toBe('Consultation prénatale (CPN)')
  })

  it('keeps a code it does not know rather than call it a general visit', () => {
    expect(encounterTypeLabel('DIABETES')).toBe('DIABETES')
  })
})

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
