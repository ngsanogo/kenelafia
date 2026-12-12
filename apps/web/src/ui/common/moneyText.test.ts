import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setActiveLocale } from '@/i18n/locale'
import { currencySymbol, moneyText } from './moneyText'

describe('money on screen', () => {
  beforeEach(() => setActiveLocale('fr'))
  afterEach(() => setActiveLocale('fr'))

  it('groups francs with a space and names them FCFA', () => {
    expect(moneyText(0, 'XOF')).toBe('0 FCFA')
    expect(moneyText(999, 'XOF')).toBe('999 FCFA')
    expect(moneyText(12_500, 'XAF')).toBe('12 500 FCFA')
    expect(moneyText(1_000_000, 'XOF')).toBe('1 000 000 FCFA')
    expect(moneyText(-12_500, 'XOF')).toBe('-12 500 FCFA')
  })

  it('writes the cents of a currency that has them, as the reader’s language does', () => {
    expect(moneyText(12_550, 'EUR')).toMatch(/^125,50\s€$/)
    expect(moneyText(-5, 'EUR')).toMatch(/^-0,05\s€$/)
    setActiveLocale('en')
    expect(moneyText(12_550, 'EUR')).toBe('€125.50')
  })

  it('names the currency on its own, for a field label', () => {
    expect(currencySymbol('XOF')).toBe('FCFA')
    expect(currencySymbol('EUR')).toBe('€')
  })
})
