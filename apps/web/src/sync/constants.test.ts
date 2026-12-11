import { describe, expect, it } from 'vitest'
import { withJitter, SYNC_INTERVAL_JITTER_FRACTION } from './constants'

describe('withJitter', () => {
  it('stays within ±fraction of the base delay', () => {
    const base = 10_000
    for (let i = 0; i < 50; i++) {
      const v = withJitter(base, 0.2)
      expect(v).toBeGreaterThanOrEqual(base * 0.8)
      expect(v).toBeLessThanOrEqual(base * 1.2)
    }
  })

  it('returns the base when fraction is 0', () => {
    expect(withJitter(5_000, 0)).toBe(5_000)
  })

  it('uses the shared default fraction', () => {
    expect(SYNC_INTERVAL_JITTER_FRACTION).toBeGreaterThan(0)
    expect(withJitter(1_000)).toBeGreaterThanOrEqual(1_000 * (1 - SYNC_INTERVAL_JITTER_FRACTION))
  })
})
