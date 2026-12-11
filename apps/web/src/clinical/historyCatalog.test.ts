import { describe, expect, it } from 'vitest'
import {
  getConcept,
  getValueSet,
  historyConceptCodes,
  historyFamilyOf,
  validateContentPack,
} from './registry'
import { HISTORY_CONCEPTS, HISTORY_VALUE_SETS, VS_ATCD_MEDICAUX } from './historyCatalog'

describe('history catalog — registration & integrity', () => {
  it('registers coded history concepts with multiSelect', () => {
    for (const code of ['atcd-medicaux-codes', 'atcd-chirurgicaux-codes', 'atcd-familiaux-codes']) {
      const c = getConcept(code)
      expect(c?.isHistory).toBe(true)
      expect(c?.multiSelect).toBe(true)
      expect(c?.valueType).toBe('code')
    }
  })

  it('includes CPN facteurs-risque in historyConceptCodes', () => {
    expect(historyConceptCodes()).toContain('facteurs-risque')
    expect(historyFamilyOf('facteurs-risque')).toBe('obstetric')
  })

  it('provides primary-care medical history value set', () => {
    const vs = getValueSet(VS_ATCD_MEDICAUX)
    expect(vs!.answers.length).toBeGreaterThanOrEqual(8)
    expect(HISTORY_CONCEPTS.length).toBe(4)
  })

  it.each(HISTORY_VALUE_SETS.map((vs) => [vs.id, vs] as const))(
    '%s lists its answers in alphabetical order of their French label',
    (_id, vs) => {
      const labels = vs.answers.map((a) => a.frLabel)
      const sorted = [...labels].sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }))
      expect(labels).toEqual(sorted)
    },
  )

  it('lists the CPN risk factors that are also general history items under the same code and label', () => {
    const general = new Map(HISTORY_VALUE_SETS.flatMap((vs) => vs.answers).map((a) => [a.code, a]))
    const shared = getValueSet('VS_FACTEURS_RISQUE')!.answers.filter((a) => general.has(a.code))
    expect(shared.map((a) => a.code)).toContain('DREPANOCYTOSE')
    expect(shared.filter((a) => general.get(a.code)!.frLabel !== a.frLabel)).toEqual([])
  })

  it('keeps the whole signed content pack valid', () => {
    expect(validateContentPack()).toEqual([])
  })
})
