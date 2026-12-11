import { describe, expect, it, beforeEach } from 'vitest'
import { createRateLimiter, clientIpFromRequest, DEFAULT_MAX_KEYS } from './rateLimit.js'

describe('createRateLimiter', () => {
  const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 })

  beforeEach(() => limiter.reset())

  it('allows up to the limit then refuses', () => {
    expect(limiter.take('a').allowed).toBe(true)
    expect(limiter.take('a').allowed).toBe(true)
    expect(limiter.take('a').allowed).toBe(true)
    const blocked = limiter.take('a')
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSec).toBeGreaterThan(0)
  })

  it('isolates keys', () => {
    expect(limiter.take('x').allowed).toBe(true)
    expect(limiter.take('y').allowed).toBe(true)
  })

  it('resets after the window', () => {
    const now = 1_000_000
    expect(limiter.take('z', now).allowed).toBe(true)
    expect(limiter.take('z', now).allowed).toBe(true)
    expect(limiter.take('z', now).allowed).toBe(true)
    expect(limiter.take('z', now).allowed).toBe(false)
    expect(limiter.take('z', now + 60_001).allowed).toBe(true)
  })
})

/**
 * Pins the key-space ceiling: pruning only expired buckets is not enough, since a flood inside one
 * window produces none.
 *
 * Sabotage to check these are not decoration: delete the `evictToCeiling()` call in `take` and the
 * first test reports 5 000 keys instead of 100; keep the eviction but drop the `delete` before
 * `set` on the hot path and the second test evicts the flooder instead of the idle keys.
 */
describe('createRateLimiter — bounded key space', () => {
  it('holds the map at the ceiling while every bucket is still live', () => {
    const limiter = createRateLimiter({ limit: 10, windowMs: 60_000, maxKeys: 100 })
    const now = 5_000_000
    // All within one window, so NOTHING is expired: the old prune had nothing to reclaim.
    for (let i = 0; i < 5_000; i++) limiter.take(`ip-${i}`, now)
    expect(limiter.size()).toBe(100)
  })

  it('evicts the idle keys, never the one being hammered', () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, maxKeys: 10 })
    const now = 5_000_000
    // The attacker opens a bucket and burns it to the limit.
    expect(limiter.take('flooder', now).allowed).toBe(true)
    expect(limiter.take('flooder', now).allowed).toBe(true)
    expect(limiter.take('flooder', now).allowed).toBe(true)
    expect(limiter.take('flooder', now).allowed).toBe(false)
    // Then floods distinct keys, hoping to push its own bucket out and win a fresh counter.
    for (let i = 0; i < 1_000; i++) {
      limiter.take(`decoy-${i}`, now)
      // …while keeping its own key hot, which is what makes it the most-recently-used entry.
      expect(limiter.take('flooder', now).allowed).toBe(false)
    }
    expect(limiter.size()).toBe(10)
  })

  it('defaults to a ceiling rather than to unbounded growth', () => {
    expect(DEFAULT_MAX_KEYS).toBeGreaterThan(0)
    expect(Number.isFinite(DEFAULT_MAX_KEYS)).toBe(true)
    const limiter = createRateLimiter({ limit: 5, windowMs: 60_000 })
    const now = 7_000_000
    for (let i = 0; i < DEFAULT_MAX_KEYS + 500; i++) limiter.take(`k-${i}`, now)
    expect(limiter.size()).toBe(DEFAULT_MAX_KEYS)
  })

  it('still reclaims expired buckets, so the steady state stays far below the ceiling', () => {
    const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, maxKeys: 1_000 })
    const now = 9_000_000
    for (let i = 0; i < 500; i++) limiter.take(`gone-${i}`, now)
    expect(limiter.size()).toBe(500)
    // One window later every one of those has expired; the sweep runs and reclaims them.
    limiter.take('fresh', now + 60_001)
    expect(limiter.size()).toBe(1)
  })
})

describe('clientIpFromRequest', () => {
  it('ignores a client-supplied X-Real-IP and keeps the last X-Forwarded-For hop', () => {
    const headers = new Headers({
      'x-real-ip': '203.0.113.9',
      'x-forwarded-for': '10.0.0.2, 10.0.0.1',
    })
    expect(clientIpFromRequest(headers)).toBe('10.0.0.1')
  })

  it('uses the LAST X-Forwarded-For hop (the address the edge appended)', () => {
    const headers = new Headers({ 'x-forwarded-for': ' 10.0.0.2, 10.0.0.1 ' })
    expect(clientIpFromRequest(headers)).toBe('10.0.0.1')
  })

  it('does not let X-Real-IP alone choose a bucket', () => {
    const headers = new Headers({ 'x-real-ip': '203.0.113.9' })
    expect(clientIpFromRequest(headers)).toBe('unknown')
  })

  it('falls back to unknown when no proxy headers are present', () => {
    expect(clientIpFromRequest(new Headers())).toBe('unknown')
  })
})
