import { describe, expect, it } from 'vitest'
import { contrastRatio, parseColor } from './contrast'

describe('parseColor', () => {
  it('reads the forms the theme tokens are written in', () => {
    expect(parseColor('#16181d')).toEqual([22, 24, 29])
    expect(parseColor(' #FFF ')).toEqual([255, 255, 255])
    expect(parseColor('rgb(22 24 29)')).toEqual([22, 24, 29])
    expect(parseColor('rgb(22, 24, 29)')).toEqual([22, 24, 29])
  })

  it('refuses a translucent colour, whose contrast depends on what lies under it', () => {
    expect(parseColor('rgb(22 24 29 / 0.45)')).toBeNull()
    expect(parseColor('rgba(0, 0, 0, 60%)')).toBeNull()
    expect(parseColor('rgb(0 0 0 / 1)')).toEqual([0, 0, 0])
  })

  it('refuses what it does not recognise rather than guessing', () => {
    expect(parseColor('')).toBeNull()
    expect(parseColor('var(--color-ink)')).toBeNull()
    expect(parseColor('#12345')).toBeNull()
    expect(parseColor('rgb(300 0 0)')).toBeNull()
  })
})

describe('contrastRatio', () => {
  it('spans 1:1 to 21:1, whichever colour comes first', () => {
    const black = parseColor('#000')!
    const white = parseColor('#fff')!
    expect(contrastRatio(black, white)).toBeCloseTo(21, 5)
    expect(contrastRatio(white, black)).toBeCloseTo(21, 5)
    expect(contrastRatio(white, white)).toBe(1)
  })

  it('agrees with the WCAG reference value for a mid grey on white', () => {
    // #767676 is the classic lightest grey that still passes 4.5:1 on white (4.54:1).
    expect(contrastRatio(parseColor('#767676')!, parseColor('#fff')!)).toBeCloseTo(4.54, 2)
  })
})
