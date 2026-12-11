import { describe, expect, it } from 'vitest'
import { csvField as omopCsvField } from '../../omop-cdm/src/csv'
import { csvField } from './csv'

describe('csvField', () => {
  it('leaves an ordinary value untouched', () => {
    expect(csvField('Riverville')).toBe('Riverville')
    expect(csvField('42')).toBe('42')
  })

  it('quotes and doubles quotes for CSV structure', () => {
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('say "hi"')).toBe('"say ""hi"""')
    expect(csvField('line1\nline2')).toBe('"line1\nline2"')
  })

  /** Leading formula chars execute in Excel/LibreOffice; apostrophe neutralises them. */
  it.each([
    ['=1+1', "'=1+1"],
    ['+1+1', "'+1+1"],
    ['-1+1', "'-1+1"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\tinjected', "'\tinjected"],
  ])('defuses a leading formula character: %s', (input, expected) => {
    expect(csvField(input)).toBe(expected)
  })

  it('defuses a formula AND applies CSV quoting when both are needed', () => {
    expect(csvField('=HYPERLINK("http://evil","x")')).toBe('"\'=HYPERLINK(""http://evil"",""x"")"')
  })

  it('handles the empty string', () => {
    expect(csvField('')).toBe('')
  })

  it('matches the OMOP copy, which cannot import this package at runtime', () => {
    for (const value of [
      'Riverville',
      'a,b',
      'say "hi"',
      'line1\nline2',
      '=HYPERLINK("http://evil","x")',
      '',
    ]) {
      expect(omopCsvField(value)).toBe(csvField(value))
    }
  })
})
