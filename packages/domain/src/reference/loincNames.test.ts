import { describe, expect, it } from 'vitest'
import { EXAM_CATALOG } from './examCatalog'
import { LOINC_NAMES, loincDisplayName } from './loincNames'

describe('LOINC names', () => {
  it('names every LOINC code the exam catalogue carries', () => {
    const unnamed = EXAM_CATALOG.filter((e) => e.loinc && !loincDisplayName(e.loinc)).map((e) => e.code)
    expect(unnamed).toEqual([])
  })

  it('holds a well-formed code and a non-empty name on every row', () => {
    for (const [code, name] of Object.entries(LOINC_NAMES)) {
      expect(code, code).toMatch(/^\d{1,7}-\d$/)
      expect(name.trim(), code).toBe(name)
      expect(name.length, code).toBeGreaterThan(0)
    }
  })

  it('answers nothing for a code the repository does not carry', () => {
    expect(loincDisplayName('0-0')).toBeUndefined()
    expect(loincDisplayName('toString')).toBeUndefined()
  })
})
