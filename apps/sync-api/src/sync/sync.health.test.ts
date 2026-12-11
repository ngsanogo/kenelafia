import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { assertReady } from '../test/support.js'
import { bootSyncApiFixture, syncAuthHeaders } from './testHelpers.js'

describe('sync API (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  // Unique per run — see sync/testHelpers.ts and the former sync.test.ts deviceId note.
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    personSession = boot.personSession
  })

  afterAll(async () => {
    await pool?.end()
  })

  it('health responds ok', async () => {
    assertReady(token, 'token')
    const app = createApp(pool)
    const res = await app.request('/api/v1/health')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { db: string; status: string }
    expect(body.db).toBe('up')
    expect(body.status).toBe('ok')
  })

  it('attachment upload-url returns 503 when S3 is not configured', async () => {
    assertReady(token, 'token')
    const app = createApp(pool)
    const attachmentId = '00000000-0000-4000-8000-0000000000b1'
    const res = await app.request(`/api/v1/sync/attachments/${attachmentId}/upload-url`, {
      method: 'POST',
      headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        sha256: 'a'.repeat(64),
        size: 12,
        contentType: 'application/pdf',
      }),
    })
    expect(res.status).toBe(503)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('storage.disabled')
  })
})
