import { describe, expect, it } from 'vitest'
import { isSensitiveEncounter, readableEncounters } from './sensitiveEncounter'

describe('sensitiveEncounter', () => {
  it('treats an absent or cleared mark as an ordinary visit', () => {
    expect(isSensitiveEncounter({})).toBe(false)
    expect(isSensitiveEncounter({ sensitive: false })).toBe(false)
    expect(isSensitiveEncounter({ sensitive: true })).toBe(true)
  })

  it('reads only a boolean true as the mark', () => {
    expect(isSensitiveEncounter({ sensitive: 'true' })).toBe(false)
    expect(isSensitiveEncounter({ sensitive: 1 })).toBe(false)
    expect(isSensitiveEncounter({ sensitive: null })).toBe(false)
  })

  it('filters sensitive visits when the viewer lacks the right', () => {
    const rows = [{ id: 'a', sensitive: false }, { id: 'b', sensitive: true }, { id: 'c' }]
    expect(readableEncounters(rows, true).map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(readableEncounters(rows, false).map((r) => r.id)).toEqual(['a', 'c'])
  })
})
