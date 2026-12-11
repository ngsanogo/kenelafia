import { describe, expect, it } from 'vitest'
import { isPublishableCount, rollUpSmallCounts, suppressSmallCounts } from './smallCounts'

describe('smallCounts', () => {
  it('keeps zeros and large cells, suppresses 1..(floor-1)', () => {
    const { published, suppressed } = suppressSmallCounts([
      { key: 'a', count: 0 },
      { key: 'b', count: 3 },
      { key: 'c', count: 5 },
      { key: 'd', count: 12 },
    ])
    expect(published.map((c) => c.key)).toEqual(['a', 'c', 'd'])
    expect(suppressed.map((c) => c.key)).toEqual(['b'])
  })

  it('isPublishableCount mirrors the rule', () => {
    expect(isPublishableCount(0)).toBe(true)
    expect(isPublishableCount(4)).toBe(false)
    expect(isPublishableCount(5)).toBe(true)
  })
})

describe('rollUpSmallCounts', () => {
  const total = (r: ReturnType<typeof rollUpSmallCounts>) =>
    r.rows.reduce((n, c) => n + c.count, 0) + (r.other && 'count' in r.other ? r.other.count : 0)

  it('leaves a breakdown with no small cell untouched', () => {
    const cells = [
      { key: 'a', count: 0 },
      { key: 'b', count: 9 },
    ]
    expect(rollUpSmallCounts(cells)).toEqual({ rows: cells, other: null })
  })

  it('rolls small cells into one row whose sum is publishable, and keeps the total', () => {
    const r = rollUpSmallCounts([
      { key: 'a', count: 3 },
      { key: 'b', count: 4 },
      { key: 'c', count: 20 },
    ])
    expect(r.rows).toEqual([{ key: 'c', count: 20 }])
    expect(r.other).toEqual({ count: 7 })
    expect(total(r)).toBe(27)
  })

  it('folds in the smallest published cell when the small cells alone are still below the floor', () => {
    // A lone 2 would be recoverable as `total − visible`; folding the 6 makes the hidden pair 8.
    const r = rollUpSmallCounts([
      { key: 'a', count: 2 },
      { key: 'b', count: 6 },
      { key: 'c', count: 30 },
    ])
    expect(r.rows).toEqual([{ key: 'c', count: 30 }])
    expect(r.other).toEqual({ count: 8 })
    // No visible row alone reveals a count under the floor, and the total is intact.
    expect(r.rows.every((c) => c.count === 0 || c.count >= 5)).toBe(true)
    expect(total(r)).toBe(38)
  })

  it('states nothing when the whole breakdown is below the floor', () => {
    const r = rollUpSmallCounts([
      { key: 'a', count: 1 },
      { key: 'b', count: 2 },
    ])
    expect(r.other).toEqual({ belowFloor: true })
    expect(r.rows).toEqual([])
  })

  it('keeps empty cells visible', () => {
    const r = rollUpSmallCounts([
      { key: 'quiet', count: 0 },
      { key: 'a', count: 2 },
      { key: 'b', count: 9 },
    ])
    expect(r.rows.map((c) => c.key)).toEqual(['quiet'])
    expect(r.other).toEqual({ count: 11 })
  })
})
