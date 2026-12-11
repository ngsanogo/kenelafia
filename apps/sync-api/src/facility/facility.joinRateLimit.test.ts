import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest'
import pg from 'pg'
import { createApp } from '../app.js'
import { createPool, runMigrations, databaseUrl } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { joinRateLimiter } from '../runtime/rateLimit.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

/**
 * Installation-key join must share the enroll-class IP limit — unlimited `/join` is key guessing.
 * Uses the last X-Forwarded-For hop, the address the edge appends. X-Real-IP is
 * ignored, so it cannot separate these buckets.
 */
describe('facility join rate limit', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(() => {
    joinRateLimiter.reset()
  })

  it('returns 429 + Retry-After after the per-IP threshold', async () => {
    const app = createApp(pool)
    const headers = {
      'Content-Type': 'application/json',
      'X-Forwarded-For': '203.0.113.77',
    }
    const body = JSON.stringify({ installationKey: 'not-a-real-installation-key' })

    for (let i = 0; i < 30; i++) {
      const res = await app.request('/api/v1/facility/join', { method: 'POST', headers, body })
      expect(res.status, `attempt ${i + 1}`).not.toBe(429)
    }

    const blocked = await app.request('/api/v1/facility/join', { method: 'POST', headers, body })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toMatch(/^\d+$/)
    expect(((await blocked.json()) as { code: string }).code).toBe('rate.limited')
  })

  it('does not block a different IP still under the limit', async () => {
    const app = createApp(pool)
    const body = JSON.stringify({ installationKey: 'not-a-real-installation-key' })

    for (let i = 0; i < 30; i++) {
      await app.request('/api/v1/facility/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.77' },
        body,
      })
    }

    const other = await app.request('/api/v1/facility/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.88' },
      body,
    })
    expect(other.status).not.toBe(429)
  })
})
