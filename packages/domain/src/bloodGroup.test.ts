import { describe, expect, it } from 'vitest'
import { ABO_GROUPS, normalizeBloodGroup } from './bloodGroup'

describe('ABO blood group (#368)', () => {
  it('lists exactly the four determined groups in picker order', () => {
    expect(ABO_GROUPS).toEqual(['A', 'B', 'AB', 'O'])
  })

  it('normalises casing and surrounding space', () => {
    expect(normalizeBloodGroup(' a ')).toBe('A')
    expect(normalizeBloodGroup('o')).toBe('O')
    expect(normalizeBloodGroup('ab')).toBe('AB')
    expect(normalizeBloodGroup('AB')).toBe('AB')
  })

  it('returns undefined for anything that does not map cleanly (never half-invents)', () => {
    // A combined "O+" is NOT split — rhesus is a separate field; guessing would drop half.
    expect(normalizeBloodGroup('O+')).toBeUndefined()
    expect(normalizeBloodGroup('groupe O')).toBeUndefined()
    expect(normalizeBloodGroup('')).toBeUndefined()
    expect(normalizeBloodGroup(undefined)).toBeUndefined()
    expect(normalizeBloodGroup(null)).toBeUndefined()
  })
})
