/**
 * Per-device rate limits on the authenticated sync + attachment group.
 *
 * A stolen device token could flood `/api/v1/sync/*` — push, pull, presign — with no app-level
 * bound; only Traefik's per-IP edge cap stood in the way, and a facility's workstations share one
 * IP. These tests prove, through the real HTTP app, that a flood from one valid token is refused
 * with 429 + Retry-After BEFORE resource exhaustion, while a legitimate sync volume is never
 * throttled. The limits are module singletons (like the enroll/login limiters), so `beforeEach`
 * resets them for isolation.
 *
 * Requires PostgreSQL (`bootSyncApiFixture` enrols a real device): a suite finishing in a few ms
 * means the database was absent and nothing ran.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { assertReady } from '../test/support.js'
import { authedSyncRateLimiter, syncPushRateLimiter } from '../runtime/rateLimit.js'
import { bootSyncApiFixture, syncAuthHeaders } from './testHelpers.js'

describe('authenticated sync rate limits (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-ratelimit-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''
  let app: ReturnType<typeof createApp>

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    personSession = boot.personSession
    app = createApp(pool)
  })

  afterAll(async () => {
    await pool?.end()
  })

  beforeEach(() => {
    authedSyncRateLimiter.reset()
    syncPushRateLimiter.reset()
  })

  const bearer = (): Record<string, string> => ({ Authorization: `Bearer ${token}` })

  it('never throttles a legitimate sync volume', async () => {
    assertReady(token, 'token')
    // Tens of authed requests in quick succession is ordinary catch-up sync — none may be refused.
    for (let i = 0; i < 50; i++) {
      const res = await app.request('/api/v1/sync/status', { headers: bearer() })
      expect(res.status, `legitimate request ${i} was rate-limited`).not.toBe(429)
    }
  })

  it('returns 429 with Retry-After once a device floods the group limit', async () => {
    assertReady(token, 'token')
    // A nonexistent path still runs the auth + rate-limit middleware (both `use('*')`) before the
    // 404, so it counts against the device without paying a route handler's cost. Everything under
    // the limit passes (404 here); the request past it is the flood, refused with a Retry-After.
    let allowed = 0
    let limited: Response | undefined
    for (let i = 0; i < 700 && !limited; i++) {
      const res = await app.request('/api/v1/sync/__flood_probe__', { headers: bearer() })
      if (res.status === 429) limited = res
      else allowed++
    }
    expect(limited, 'the flood was never refused').toBeDefined()
    expect(limited?.status).toBe(429)
    expect(limited?.headers.get('Retry-After')).toBeTruthy()
    // The cap must be high enough that real sync never reaches it: at least the configured 600.
    expect(allowed, 'the limit throttled a legitimate volume').toBeGreaterThanOrEqual(600)
  })

  it('caps push tighter than the group — the expensive path is refused first', async () => {
    assertReady(token, 'token')
    // With a valid person session (the group refuses a push without one before this limiter, which
    // is cheap: a JWT check and no database work), the push rate-limit middleware runs before the
    // body limit, so a bodyless push still counts. It must be refused around its own limit (120),
    // well before the group limit (600) — proving the tighter cap on the one route that writes
    // under RLS.
    let attempts = 0
    let limited: Response | undefined
    for (let i = 0; i < 200 && !limited; i++) {
      attempts++
      const res = await app.request('/api/v1/sync/push', {
        method: 'POST',
        headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
        body: '{}',
      })
      if (res.status === 429) limited = res
    }
    expect(limited?.status).toBe(429)
    expect(limited?.headers.get('Retry-After')).toBeTruthy()
    expect(attempts, 'push should be capped near its own 120, not the group 600').toBeLessThanOrEqual(
      121,
    )
    expect(attempts).toBeGreaterThan(100)
  })
})
