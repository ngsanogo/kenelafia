import { describe, expect, it } from 'vitest'
import type { Tariff, TariffCategory } from './entities'
import { groupTariffsByCategory, isTariffCodeTaken, TARIFF_CATEGORY_ORDER } from './tariffGrid'

function tariff(code: string, category: TariffCategory, label = code): Tariff {
  return { kind: 'Tariff', code, label, category, priceXof: 1000, active: true } as unknown as Tariff
}

describe('groupTariffsByCategory', () => {
  it('orders sections by the visit, not by the alphabet', () => {
    // Alphabetical input — what `listTariffs` returns.
    const sections = groupTariffsByCategory([
      tariff('C', 'consultation'),
      tariff('I', 'investigation'),
      tariff('M', 'medication'),
      tariff('P', 'procedure'),
    ])
    expect(sections.map((s) => s.category)).toEqual([
      'consultation',
      'procedure',
      'investigation',
      'medication',
    ])
  })

  it('drops empty categories instead of rendering empty headings', () => {
    const sections = groupTariffsByCategory([tariff('C', 'consultation')])
    expect(sections).toHaveLength(1)
    expect(sections[0]?.category).toBe('consultation')
  })

  it('keeps every tariff of a category together, preserving the incoming order', () => {
    const sections = groupTariffsByCategory([
      tariff('A', 'procedure', 'Alpha'),
      tariff('B', 'consultation', 'Beta'),
      tariff('C', 'procedure', 'Gamma'),
    ])
    const procedures = sections.find((s) => s.category === 'procedure')
    expect(procedures?.tariffs.map((t) => t.label)).toEqual(['Alpha', 'Gamma'])
  })

  it('NEVER drops a tariff whose category is outside the known order', () => {
    const rogue = tariff('X', 'surgery' as TariffCategory)
    const sections = groupTariffsByCategory([tariff('C', 'consultation'), rogue])
    expect(sections.flatMap((s) => s.tariffs)).toHaveLength(2)
    expect(sections.at(-1)?.category).toBe('surgery')
  })

  it('returns nothing for an empty grid', () => {
    expect(groupTariffsByCategory([])).toEqual([])
  })

  it('covers every category the domain declares', () => {
    const all: TariffCategory[] = ['consultation', 'procedure', 'investigation', 'medication', 'other']
    expect([...TARIFF_CATEGORY_ORDER].sort()).toEqual([...all].sort())
  })
})

describe('isTariffCodeTaken', () => {
  const existing = [tariff('CONSULT-GEN', 'consultation')]

  it('detects an exact duplicate', () => {
    expect(isTariffCodeTaken('CONSULT-GEN', existing)).toBe(true)
  })

  it('detects a duplicate that differs only by case or spacing', () => {
    expect(isTariffCodeTaken('  consult-gen  ', existing)).toBe(true)
  })

  it('accepts a genuinely new code', () => {
    expect(isTariffCodeTaken('CONSULT-SPEC', existing)).toBe(false)
  })

  it('treats a blank code as not-taken (the form guards emptiness separately)', () => {
    expect(isTariffCodeTaken('   ', existing)).toBe(false)
  })
})
