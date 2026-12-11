import { describe, expect, it } from 'vitest'
import { beginDemoSeed, type DemoSeedLatch } from './demoSeedLatch'

describe('beginDemoSeed', () => {
  it('refuses a second begin while the first attempt is still open', () => {
    const latch: DemoSeedLatch = { current: false }
    const first = beginDemoSeed(latch)
    expect(first).not.toBeNull()
    expect(latch.current).toBe(true)
    expect(beginDemoSeed(latch)).toBeNull()
  })

  it('releases the latch on cancel so a remount can seed again', () => {
    const latch: DemoSeedLatch = { current: false }
    const first = beginDemoSeed(latch)!
    first.cancel()
    expect(first.abandoned).toBe(true)
    expect(latch.current).toBe(false)

    const second = beginDemoSeed(latch)
    expect(second).not.toBeNull()
    expect(second!.abandoned).toBe(false)
    expect(latch.current).toBe(true)
  })

  it('fails open without cancel: a finished attempt that never releases leaves the splash latched', () => {
    // Without cancel clearing the latch, begin stays null (splash stuck).
    const latch: DemoSeedLatch = { current: false }
    const first = beginDemoSeed(latch)!
    expect(beginDemoSeed(latch)).toBeNull()
    expect(first.abandoned).toBe(false)
    first.cancel()
    expect(beginDemoSeed(latch)).not.toBeNull()
  })
})
