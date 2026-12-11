import { describe, expect, it } from 'vitest'
import { csvCell, csvRow } from './csv'

describe('csvCell — semicolon CSV for the cash-desk exports', () => {
  it('quotes a cell holding the separator, a quote or a line break', () => {
    expect(csvCell('Mutuelle; section 2')).toBe('"Mutuelle; section 2"')
    expect(csvCell('ref "A12"')).toBe('"ref ""A12"""')
    expect(csvCell('ligne 1\nligne 2')).toBe('"ligne 1\nligne 2"')
    expect(csvCell('a\rb')).toBe('"a\rb"')
  })

  it('leaves a comma alone: it is not the separator here', () => {
    expect(csvCell('12,5')).toBe('12,5')
  })

  it('defuses a text cell a spreadsheet would evaluate as a formula', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"')
    expect(csvCell('+33 6 00')).toBe("'+33 6 00")
    expect(csvCell('-x')).toBe("'-x")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('\tcmd')).toBe("'\tcmd")
  })

  it('writes a negative AMOUNT as a number, never as text', () => {
    expect(csvCell(-500)).toBe('-500')
    expect(csvCell(12500)).toBe('12500')
  })
})

describe('csvRow', () => {
  it('joins cells with the separator, each escaped on its own', () => {
    expect(csvRow(['R-1', 'a;b', -500, '=1+1'])).toBe('R-1;"a;b";-500;\'=1+1')
  })
})
