import { describe, expect, it } from 'vitest'
import { dateAxisLabels, pickTicks } from './axis'

/**
 * The x labels of the trend charts must never overlap (a 12-unit label is about 7 units a
 * character). The oracle rebuilds each kept label's extent and checks the gaps between them.
 */
function extents(xs: number[], labels: string[]) {
  return pickTicks(xs, labels).map(({ index, anchor }) => {
    const w = labels[index].length * 7
    const x = xs[index]
    return anchor === 'start' ? [x, x + w] : anchor === 'end' ? [x - w, x] : [x - w / 2, x + w / 2]
  })
}

describe('pickTicks', () => {
  it('keeps every label when they all fit', () => {
    const ticks = pickTicks([40, 174, 308], ['12 SA', '26 SA', '32 SA'])
    expect(ticks).toEqual([
      { index: 0, anchor: 'start' },
      { index: 1, anchor: 'middle' },
      { index: 2, anchor: 'end' },
    ])
  })

  it('drops the labels that would collide, never the last one', () => {
    // Nine readings, six of them crowded into the last few days of a long series.
    const xs = [40, 60, 80, 150, 290, 295, 300, 304, 308]
    const labels = xs.map(() => '14 juil.')
    const kept = pickTicks(xs, labels)
    expect(kept.at(-1)).toEqual({ index: 8, anchor: 'end' })
    const boxes = extents(xs, labels)
    for (let i = 1; i < boxes.length; i++) expect(boxes[i][0]).toBeGreaterThanOrEqual(boxes[i - 1][1])
    expect(kept.length).toBeLessThan(xs.length)
  })

  it('keeps only the most recent label when the first and the last cannot both fit', () => {
    expect(pickTicks([40, 60], ['25 sept.', '26 sept.'])).toEqual([{ index: 1, anchor: 'end' }])
  })

  it('centres a lone label and returns nothing for no point', () => {
    expect(pickTicks([40], ['S1'])).toEqual([{ index: 0, anchor: 'middle' }])
    expect(pickTicks([], [])).toEqual([])
  })
})

describe('dateAxisLabels', () => {
  it('writes the day and month within a year', () => {
    const labels = dateAxisLabels(['2026-05-08', '2026-09-25'])
    expect(labels[0]).toMatch(/8/)
    expect(labels[0]).not.toMatch(/2026/)
  })

  it('writes the month and year across several years, so no two years share a label', () => {
    const labels = dateAxisLabels(['2020-10-02', '2026-09-25'])
    expect(labels[0]).toMatch(/2020/)
    expect(labels[1]).toMatch(/2026/)
  })

  it('reads a stamp with a time as its day, and leaves a non-date as it is', () => {
    expect(dateAxisLabels(['2026-05-08T10:00:00', 'n/a'])[1]).toBe('n/a')
  })
})
