import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type pg from 'pg'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import {
  bindDeviceToRole,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
} from '../sync/testHelpers.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

beforeEach(() => {
  vi.stubEnv('WEBAUTHN_RP_ID', 'app.example')
  vi.stubEnv('WEBAUTHN_ORIGIN', 'https://app.example')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('POST /facility/mfa/webauthn/register/begin (PostgreSQL)', () => {
  it('names the passkey after the account, and keeps the id as its handle', async () => {
    const { siteId } = await seedSignedInSite(pool)
    const userId = randomUUID()
    const session = await bindDeviceToRole(pool, siteId, randomUUID(), userId, 'Nurse')
    const username = `fatou.${randomUUID().slice(0, 8)}`
    await withTenant(pool, siteId, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE facility_users SET username = $3, name = $4 WHERE site_id = $1 AND user_id = $2`,
        [siteId, userId, username, 'Fatou Keïta'],
      )
      expect(rowCount).toBe(1)
    })

    const res = await createApp(pool).request('/api/v1/facility/mfa/webauthn/register/begin', {
      method: 'POST',
      headers: syncAuthHeaders(session.token, session.personSession),
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      options: { user: { id: string; name: string; displayName: string } }
    }
    expect(body.options.user.name).toBe(username)
    expect(body.options.user.displayName).toBe('Fatou Keïta')
    // The handle identifies the account to the authenticator: it must not follow the name.
    expect(Buffer.from(body.options.user.id, 'base64url').toString('utf8')).toBe(userId)
  })
})
