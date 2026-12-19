import { describe, expect, it } from 'vitest'
import {
  currencyDigits,
  DEFAULT_CURRENCY,
  formatMoney,
  isCurrency,
  toMajorUnits,
  toMinorUnits,
} from './money.js'

describe('money', () => {
  it('knows the smallest unit of each currency', () => {
    expect(currencyDigits(DEFAULT_CURRENCY)).toBe(0)
    expect(currencyDigits('EUR')).toBe(2)
    expect(currencyDigits('TND')).toBe(3)
  })

  it('takes a currency this runtime can name, and nothing else', () => {
    expect(['XOF', 'GNF', 'MAD', 'EUR'].every(isCurrency)).toBe(true)
    for (const bad of ['eur', 'EURO', 'ZZZ', '', 952, null, undefined])
      expect(isCurrency(bad)).toBe(false)
  })

  it('goes from the stored integer to the written number and back without losing a cent', () => {
    for (const currency of ['XOF', 'EUR', 'TND']) {
      for (const amount of [0, 1, 29, 1_999, 2_550, 113_800_005]) {
        expect(toMinorUnits(toMajorUnits(amount, currency), currency)).toBe(amount)
      }
    }
    expect(toMinorUnits(1.15, 'EUR')).toBe(115) // 1.15 × 100 is 114.99999999999999
  })

  it('writes an amount for its reader', () => {
    expect(formatMoney(25_000, 'XOF', 'fr-FR')).toBe('25 000 FCFA')
    expect(formatMoney(25_000, 'XAF', 'en-GB')).toBe('25 000 FCFA')
    expect(formatMoney(-999, 'XOF', 'fr-FR')).toBe('-999 FCFA')
    expect(formatMoney(0, 'XOF', 'fr-FR')).toBe('0 FCFA')
    expect(formatMoney(1_000, 'XOF', 'fr-FR')).toBe('1 000 FCFA')
    expect(formatMoney(1_000_000, 'XOF', 'fr-FR')).toBe('1 000 000 FCFA')
    expect(formatMoney(-1_234_567, 'XAF', 'en-GB')).toBe('-1 234 567 FCFA')
    expect(formatMoney(2_550, 'EUR', 'fr-FR')).toMatch(/^25,50\s€$/)
    expect(formatMoney(2_550, 'EUR', 'en-GB')).toBe('€25.50')
    expect(formatMoney(-2_550, 'EUR', 'en-GB')).toBe('-€25.50')
  })
})
