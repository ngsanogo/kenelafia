import { afterEach, describe, expect, it } from 'vitest'
import { setActiveLocale } from '@/i18n/locale'
import { formatTypedNumber, parseCoordinate, parseTypedNumber } from './typedNumber'

afterEach(() => setActiveLocale('fr'))

describe('parseTypedNumber', () => {
  it.each(['fr', 'en'] as const)('reads a comma and a dot as the same decimal mark (%s)', (locale) => {
    setActiveLocale(locale)
    for (const text of ['37,5', '37.5', ' 37,50 ']) expect(parseTypedNumber(text, 20)).toBe(37.5)
    expect(parseTypedNumber('0.125', 20)).toBe(0.125)
    expect(parseTypedNumber('0,125', 20)).toBe(0.125)
    expect(parseTypedNumber('-2,25', 20)).toBe(-2.25)
    expect(parseTypedNumber('−2.25', 20)).toBe(-2.25)
    expect(parseTypedNumber('37,', 20)).toBe(37)
    expect(parseTypedNumber(',5', 20)).toBe(0.5)
  })

  it('reads thousands set apart, the way each language does it', () => {
    for (const text of ['2325', '2 325', '2\u202f325', '2\u00a0325']) {
      expect(parseTypedNumber(text)).toBe(2_325)
      expect(parseTypedNumber(text, 2)).toBe(2_325)
      expect(parseTypedNumber(text, 20)).toBe(2_325)
    }
    expect(parseTypedNumber('2.325')).toBe(2_325)
    expect(parseTypedNumber('1.250.000')).toBe(1_250_000)
    expect(parseTypedNumber('2 325,50', 2)).toBe(2_325.5)
    expect(parseTypedNumber('2.325,50', 2)).toBe(2_325.5)
    expect(parseTypedNumber('2,325.50', 2)).toBe(2_325.5)
    setActiveLocale('en')
    expect(parseTypedNumber('2,325')).toBe(2_325)
    expect(parseTypedNumber('2,325', 2)).toBe(2_325)
  })

  it('does not choose between a thousand and three decimals', () => {
    expect(parseTypedNumber('3,250', 20)).toBe(3.25)
    expect(parseTypedNumber('150.000', 20)).toBeUndefined()
    setActiveLocale('en')
    expect(parseTypedNumber('3.250', 20)).toBe(3.25)
    expect(parseTypedNumber('150,000', 20)).toBeUndefined()
  })

  it('reads nothing rather than rounding or dropping a character', () => {
    for (const text of [
      '7,5',
      '7.5',
      '',
      ' ',
      '-',
      ',',
      'abc',
      '12 cm',
      '1,2,3',
      '12,34,567',
      '1.2,3',
    ]) {
      expect(parseTypedNumber(text)).toBeUndefined()
    }
    // Neither 26,50 nor 26 505: a third decimal in an amount is a slip of the finger.
    for (const text of ['26,505', '26.505', '26,5051']) {
      expect(parseTypedNumber(text, 2)).toBeUndefined()
    }
    expect(parseTypedNumber('2,325')).toBeUndefined()
  })
})

describe('parseCoordinate', () => {
  it('reads a dot and a comma as the same decimal mark, including a point a grouped reader would refuse', () => {
    expect(parseCoordinate('12.639')).toBe(12.639)
    expect(parseCoordinate('12,639')).toBe(12.639)
    expect(parseCoordinate(' -8,0029 ')).toBe(-8.0029)
    expect(parseCoordinate('+2.5')).toBe(2.5)
    for (const text of ['', 'abc', '12.639.1', '12,', '91°'])
      expect(parseCoordinate(text)).toBeUndefined()
  })
})

describe('formatTypedNumber', () => {
  it('writes every decimal, in the language of the interface, and reads back the same', () => {
    expect(formatTypedNumber(0.1234)).toBe('0,1234')
    expect(formatTypedNumber(2_325, true)).toMatch(/^2\s325$/)
    expect(formatTypedNumber(Number.NaN)).toBe('')
    setActiveLocale('en')
    expect(formatTypedNumber(37.5)).toBe('37.5')
    expect(parseTypedNumber(formatTypedNumber(2_325, true))).toBe(2_325)
  })
})
