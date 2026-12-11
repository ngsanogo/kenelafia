import { describe, expect, it } from 'vitest'
import { mapWithConcurrency } from './concurrency.js'

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('mapWithConcurrency', () => {
  it('returns results in INPUT order even when later items resolve first', async () => {
    // Delay is inversely proportional to index, so index 4 resolves before index 0. A correct
    // implementation still returns [0,10,20,30,40] — the position, not the completion time, decides.
    const out = await mapWithConcurrency([0, 1, 2, 3, 4], 8, async (n, i) => {
      await tick((5 - i) * 2)
      return n * 10
    })
    expect(out).toEqual([0, 10, 20, 30, 40])
  })

  it('never runs more than `limit` tasks at once, and does reach the limit', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const items = Array.from({ length: 20 }, (_, i) => i)
    await mapWithConcurrency(items, 3, async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await tick(5)
      inFlight--
    })
    expect(maxInFlight).toBe(3) // saturates the bound with 20 items and a limit of 3
    expect(inFlight).toBe(0) // every worker released
  })

  it('processes every item exactly once', async () => {
    const seen = new Set<number>()
    const items = Array.from({ length: 50 }, (_, i) => i)
    const out = await mapWithConcurrency(items, 7, (n) => {
      seen.add(n)
      return Promise.resolve(n)
    })
    expect(seen.size).toBe(50)
    expect(out).toEqual(items)
  })

  it('an empty input spawns no workers and resolves to []', async () => {
    let calls = 0
    const out = await mapWithConcurrency([], 4, () => {
      calls++
      return Promise.resolve(1)
    })
    expect(out).toEqual([])
    expect(calls).toBe(0)
  })

  it('runs when limit exceeds the item count (workers capped at item count)', async () => {
    const out = await mapWithConcurrency([1, 2], 10, (n) => Promise.resolve(n + 100))
    expect(out).toEqual([101, 102])
  })

  it('is FAIL-LOUD: the first rejection propagates and no further item is started', async () => {
    const started: number[] = []
    await expect(
      mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (n) => {
        started.push(n)
        if (n === 1) {
          await Promise.resolve() // reject on a microtask, before item 0's macrotask timer
          throw new Error('boom')
        }
        await tick(20)
        return n
      }),
    ).rejects.toThrow('boom')
    // With limit 2, only items 0 and 1 ever start; the abort flag stops the workers from pulling
    // items 2..5 after the failure. A silent `catch → continue` would have started all six.
    expect(started.sort((a, b) => a - b)).toEqual([0, 1])
  })

  it('refuses a limit below 1 or a non-integer limit (fail-closed, not silent clamp)', async () => {
    await expect(mapWithConcurrency([1], 0, (n) => Promise.resolve(n))).rejects.toThrow(/limit must be/)
    await expect(mapWithConcurrency([1], -3, (n) => Promise.resolve(n))).rejects.toThrow(/limit must be/)
    await expect(mapWithConcurrency([1], 1.5, (n) => Promise.resolve(n))).rejects.toThrow(
      /limit must be/,
    )
  })
})
