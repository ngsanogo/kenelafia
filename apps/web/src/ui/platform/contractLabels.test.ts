import { afterEach, describe, expect, it } from 'vitest'
import { setActiveLocale } from '@/i18n/locale'
import { readPrice } from './contractLabels'

afterEach(() => setActiveLocale('fr'))

describe('readPrice', () => {
  it('reads a grouped price in francs, and does not store a dotted thousand as sixty', () => {
    setActiveLocale('fr')
    expect(readPrice('60 000', 'XOF')).toBe(60_000)
    expect(readPrice('60.000', 'XOF')).toBe(60_000)
    expect(readPrice('60,000', 'XOF')).toBeNull()
    setActiveLocale('en')
    expect(readPrice('60,000', 'XOF')).toBe(60_000)
    expect(readPrice('60.000', 'XOF')).toBeNull()
  })

  it('reads euros with their cents, and refuses a finer amount', () => {
    expect(readPrice('25,50', 'EUR')).toBe(2_550)
    expect(readPrice('25.5', 'EUR')).toBe(2_550)
    expect(readPrice('1 500,50', 'EUR')).toBe(150_050)
    expect(readPrice('1.005', 'EUR')).toBeNull()
    expect(readPrice('', 'XOF')).toBeNull()
    expect(readPrice('-1', 'XOF')).toBeNull()
  })
})
