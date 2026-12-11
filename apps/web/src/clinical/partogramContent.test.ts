import { describe, expect, it } from 'vitest'
import { PARTOGRAM_CONCEPTS, PARTOGRAM_CONCEPT_CODES, PARTOGRAM_VALUE_SETS } from './partogramContent'
import { getConcept, getAnswer } from './registry'

describe('partogram content', () => {
  it('registers every partogram concept in the SSOT registry', () => {
    for (const code of PARTOGRAM_CONCEPT_CODES) {
      expect(getConcept(code), `${code} must resolve in the registry`).toBeDefined()
    }
  })

  it('registers the coded answer sets', () => {
    expect(getAnswer('VS_LIQUIDE_AMNIOTIQUE', 'MECONIAL')?.frLabel).toBe('Méconial')
    expect(getAnswer('VS_MOULAGE_CRANIEN', 'PLUS_3')?.frLabel).toContain('irréductible')
  })

  it('does not collide with the antenatal fetal-heart concept', () => {
    expect(getConcept('bruits-coeur-foetal')).toBeDefined()
    expect(getConcept('rythme-cardiaque-foetal')?.unitCode).toBe('/min')
    expect(PARTOGRAM_CONCEPT_CODES).not.toContain('bruits-coeur-foetal')
  })

  it('⛔ §7 — embeds NO threshold, alert line or action line', () => {
    for (const c of PARTOGRAM_CONCEPTS) {
      const asRecord = c as unknown as Record<string, unknown>
      expect(asRecord.min, `${c.code} must carry no lower limit`).toBeUndefined()
      expect(asRecord.max, `${c.code} must carry no upper limit`).toBeUndefined()
      expect(asRecord.alertBelow, `${c.code} must carry no alert line`).toBeUndefined()
      expect(asRecord.alertAbove, `${c.code} must carry no alert line`).toBeUndefined()
    }
  })

  it('⛔ §7 — carries no guessed LOINC code', () => {
    for (const c of PARTOGRAM_CONCEPTS) {
      expect(c.coding?.loinc, `${c.code} must not carry a guessed LOINC`).toBeUndefined()
    }
  })

  it('keeps every value set non-empty and uniquely coded', () => {
    for (const vs of PARTOGRAM_VALUE_SETS) {
      expect(vs.answers.length).toBeGreaterThan(1)
      const codes = vs.answers.map((a) => a.code)
      expect(new Set(codes).size).toBe(codes.length)
    }
  })
})
