/**
 * Session epoch: password change and logout kill outstanding JWTs before TTL (facility + account).
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashPassword } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { deviceTokenExpiry, hashToken, newToken } from './auth.js'
import { ECOSYSTEM_SESSION_HEADER } from '../ecosystem/session.js'
import { upsertFacilityUser } from '../facility/service.js'
import { mintPersonSession, PERSON_SESSION_HEADER } from './personSession.js'
import { openTestPool } from '../sync/testHelpers.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

async function signedInClinician() {
  const siteId = `epoch-${randomUUID().slice(0, 8)}`
  const userId = randomUUID()
  const deviceId = randomUUID()
  const deviceToken = newToken()
  await pool.query(
    `INSERT INTO sites (id, name, code_prefix, status, verified_at)
     VALUES ($1, 'Epoch Clinic', 'EPC', 'active', now())`,
    [siteId],
  )
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, 'epoch-doc', 'Dr Epoch', 'Physician', $3::jsonb)`,
    [siteId, userId, JSON.stringify(await hashPassword('Epoch-Password-1!'))],
  )
  await pool.query(
    `INSERT INTO devices (id, site_id, label, token_hash, expires_at, user_id)
     VALUES ($1, $2, 'Poste', $3, $4, $5)`,
    [deviceId, siteId, hashToken(deviceToken), deviceTokenExpiry(), userId],
  )
  const person = await mintPersonSession({ userId, siteId, deviceId, sessionEpoch: 0 })
  return {
    siteId,
    userId,
    headers: { Authorization: `Bearer ${deviceToken}`, [PERSON_SESSION_HEADER]: person.token },
  }
}

const renew = (headers: Record<string, string>) =>
  createApp(pool).request('/api/v1/facility/session/renew', { method: 'POST', headers })

describe('session epoch', () => {
  it('a copied person session works until logout, and is refused on the next request after it', async () => {
    const clinician = await signedInClinician()
    const before = await renew(clinician.headers)

    const logout = await createApp(pool).request('/api/v1/facility/logout', {
      method: 'POST',
      headers: clinician.headers,
    })
    const after = await renew(clinician.headers)

    expect(before.status).toBe(200)
    expect(logout.status).toBe(200)
    expect(after.status).toBe(401)
    expect(((await after.json()) as { code?: string }).code).toBe('auth.person_session_invalid')
  })

  it('a password change refuses a stolen person session without waiting for it to expire', async () => {
    const clinician = await signedInClinician()
    const before = await renew(clinician.headers)

    await upsertFacilityUser(pool, clinician.siteId, {
      userId: clinician.userId,
      username: 'epoch-doc',
      name: 'Dr Epoch',
      role: 'Physician',
      passwordHash: await hashPassword('Epoch-Password-2!'),
      bySelf: true,
    })
    const after = await renew(clinician.headers)

    expect(before.status).toBe(200)
    expect(after.status).toBe(401)
  })

  it('an account logout refuses a stolen account session', async () => {
    const app = createApp(pool)
    const registered = await app.request('/api/v1/ecosystem/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        login: `epoch-${randomUUID().slice(0, 8)}`,
        password: 'Epoch-Account-1!',
        displayName: 'Compte Epoch',
      }),
    })
    const stolen = ((await registered.json()) as { session: string }).session
    const asThief = { [ECOSYSTEM_SESSION_HEADER]: stolen }
    const before = await app.request('/api/v1/ecosystem/me', { headers: asThief })

    const logout = await app.request('/api/v1/ecosystem/logout', { method: 'POST', headers: asThief })
    const after = await app.request('/api/v1/ecosystem/me', { headers: asThief })

    expect(registered.status).toBe(201)
    expect(before.status).toBe(200)
    expect(logout.status).toBe(200)
    expect(after.status).toBe(401)
  })
})
