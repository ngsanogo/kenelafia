import { describe, expect, it } from 'vitest'
import { formatAxisValue, minAxisSpanFor, valueRange } from './axis'

/**
 * The value axis of a trend chart: a height of 175.9–176.1 cm was drawn as a climb, and the axis
 * read "75.8" on a French screen.
 */
describe('valueRange — a minimum span per measure', () => {
  it('widens a near-flat series around its middle to the measure’s minimum span', () => {
    // Height: 6 cm minimum → 173–179, plus a tenth of margin (0.6) either side.
    const { yMin, yMax } = valueRange([175.9, 176, 176.1], minAxisSpanFor('taille', []))
    expect(yMin).toBeCloseTo(172.4, 6)
    expect(yMax).toBeCloseTo(179.6, 6)
  })

  it('leaves a series wider than the minimum as it is, with its tenth of margin', () => {
    const { yMin, yMax } = valueRange([60, 80], minAxisSpanFor('poids', []))
    expect([yMin, yMax]).toEqual([58, 82])
  })

  it('an unlisted measure gets 5 % of its size, at least 1', () => {
    expect(minAxisSpanFor('glycemie-jeun', [200, 200])).toBe(10)
    expect(minAxisSpanFor('glycemie-jeun', [1, 1])).toBe(1)
    expect(minAxisSpanFor('frequence-cardiaque', [70])).toBe(20)
  })
})

describe('formatAxisValue — the reader’s notation', () => {
  it('writes a decimal comma in French and keeps one decimal', () => {
    expect(formatAxisValue(75.8)).toBe('75,8')
    expect(formatAxisValue(176)).toBe('176')
    expect(formatAxisValue(36.54)).toBe('36,5')
  })
})
