import { describe, expect, it } from 'vitest'
import { fmt } from './fmt'

describe('fmt', () => {
  it('substitutes every named placeholder', () => {
    expect(fmt('{count} patient(s) in {ward}', { count: 3, ward: 'Pédiatrie' })).toBe(
      '3 patient(s) in Pédiatrie',
    )
  })

  it('substitutes the same placeholder everywhere it appears', () => {
    expect(fmt('{n}/{n}', { n: 7 })).toBe('7/7')
  })

  /** Missing vars leave the `{placeholder}` visible — never `undefined` or a silent blank. */
  it('leaves an unknown placeholder untouched instead of printing undefined', () => {
    expect(fmt('{known} and {missing}', { known: 'a' })).toBe('a and {missing}')
    expect(fmt('{missing}', {})).toBe('{missing}')
  })

  it('ignores braces that are not a placeholder', () => {
    expect(fmt('{ spaced } {kebab-case} {}', { spaced: 'x' })).toBe('{ spaced } {kebab-case} {}')
  })

  it('coerces numbers and leaves a template without placeholders alone', () => {
    expect(fmt('{zero}', { zero: 0 })).toBe('0')
    expect(fmt('no placeholder here', { a: 1 })).toBe('no placeholder here')
  })
})
