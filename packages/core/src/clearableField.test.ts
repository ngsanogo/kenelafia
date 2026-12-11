import { describe, expect, it } from 'vitest'
import { clearableChoice, clearableList, clearableText } from './clearableField'

describe('clearableText', () => {
  it('sends the trimmed value when the field carries one', () => {
    expect(clearableText('  00 76 11 22 ', undefined)).toBe('00 76 11 22')
    expect(clearableText('x', 'old')).toBe('x')
  })

  /** Emptying a set field must erase it — `undefined` would be a silent no-op. */
  it('sends the empty string to CLEAR a field that previously held a value', () => {
    expect(clearableText('', '00761122')).toBe('')
    expect(clearableText('   ', 'a@b.c')).toBe('')
  })

  /** Empty over nothing → `undefined` (do not re-assert emptiness under field LWW). */
  it('sends undefined when the field is empty and the record held nothing', () => {
    expect(clearableText('', undefined)).toBeUndefined()
    expect(clearableText('   ', '')).toBeUndefined()
    expect(clearableText('', '')).toBeUndefined()
  })
})

describe('clearableChoice', () => {
  it('sends a real option as-is', () => {
    expect(clearableChoice('married', 'unknown', undefined)).toBe('married')
    expect(clearableChoice('positive', 'unknown', 'negative')).toBe('positive')
  })

  it('sends the sentinel to CLEAR a choice that previously held a real option', () => {
    expect(clearableChoice('unknown', 'unknown', 'married')).toBe('unknown')
  })

  it('sends undefined when the sentinel adds nothing', () => {
    expect(clearableChoice('unknown', 'unknown', undefined)).toBeUndefined()
    expect(clearableChoice('unknown', 'unknown', 'unknown')).toBeUndefined()
  })
})

describe('clearableList', () => {
  it('sends a non-empty list as a copy', () => {
    const input = [{ a: 1 }]
    const out = clearableList(input, undefined)
    expect(out).toEqual(input)
    expect(out).not.toBe(input)
  })

  it('sends an empty array to CLEAR a list that previously held entries', () => {
    expect(clearableList([], [{ a: 1 }])).toEqual([])
  })

  it('sends undefined when the list is empty and the record held nothing', () => {
    expect(clearableList([], undefined)).toBeUndefined()
    expect(clearableList([], [])).toBeUndefined()
  })
})
