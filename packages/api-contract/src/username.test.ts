import { describe, expect, it } from 'vitest'
import { suggestUsername, uniqueUsername, usernameProblem, disambiguateUsername } from './username.js'

describe('username', () => {
  it('suggests from display name', () => {
    expect(suggestUsername('Dr. Awa Traoré')).toBe('atraore')
    expect(suggestUsername('Koné')).toBe('kone')
  })

  it('validates format', () => {
    expect(usernameProblem('atraore')).toBeNull()
    expect(usernameProblem('ab')).toBe('too-short')
    expect(usernameProblem('1bad')).toBe('invalid-format')
    expect(usernameProblem('')).toBe('empty')
  })

  it('deduplicates with suffix', () => {
    const taken = new Set(['atraore', 'atraore2'])
    expect(uniqueUsername('atraore', taken)).toBe('atraore3')
  })

  it('disambiguateUsername uses id fragment (sync collisions)', () => {
    expect(disambiguateUsername('atraore', 'aaaa-bbbb-cccc-dddd-eeee')).toBe('atraore-aaaa')
  })
})
