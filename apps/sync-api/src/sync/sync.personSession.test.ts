/**
 * Person-session JWT gate — integration against PostgreSQL.
 *
 * Complements unit mint/verify tests: proves login mints a JWT, mutating push refuses without it,
 * accepts with it, and rejects device/sub mismatch.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import type { FacilityLoginResponse, PushChangesRequest } from '@kenelafia/api-contract'
import { hashPassword } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { mintPersonSession, PERSON_SESSION_HEADER } from '../auth/personSession.js'
import {
  bootSyncApiFixture,
  syncAuthHeaders,
  TEST_ENROLL_SECRET,
  TEST_MAIN_USER,
} from './testHelpers.js'

describe('person session — login mint + push gate', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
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

  function patientPush(entityId: string, changeId: string, hlc: string): PushChangesRequest {
    return {
      siteId,
      deviceId,
      changes: [
        {
          changeId,
          entityType: 'Patient',
          entityId,
          category: 'demographic',
          op: 'create',
          version: 1,
          baseVersion: null,
          hlc,
          deviceId,
          siteId,
          authorId: TEST_MAIN_USER,
          wallClock: '2026-07-26T10:00:00Z',
          changedFields: ['familyName', 'givenName'],
          patch: {
            id: entityId,
            kind: 'Patient',
            siteId,
            version: 1,
            updatedAtHlc: hlc,
            deletedAt: null,
            del: 0,
            familyName: 'Test',
            givenName: 'Ada',
          },
        },
      ],
    }
  }

  it('facility login returns personSession beside deviceToken', async () => {
    const password = 'PersonSessionTestPass1!'
    const passwordHash = await hashPassword(password)
    const userId = randomUUID()
    const username = `ps-${userId.slice(0, 8)}`
    const loginDevice = randomUUID()

    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, $3, 'PS User', 'Physician', $4)`,
      [siteId, userId, username, JSON.stringify(passwordHash)],
    )
    const enroll = await createApp(pool).request('/api/v1/enroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET,
      },
      body: JSON.stringify({
        siteId,
        siteName: 'CSCOM Test',
        codePrefix: 'CSK',
        deviceId: loginDevice,
      }),
    })
    expect(enroll.status).toBe(200)

    const res = await createApp(pool).request('/api/v1/facility/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteId,
        username,
        password,
        deviceId: loginDevice,
      }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as FacilityLoginResponse
    expect(body.deviceToken.length).toBeGreaterThan(20)
    expect(body.personSession.split('.')).toHaveLength(3)
    expect(Date.parse(body.personSessionExpiresAt)).toBeGreaterThan(Date.now())
  })

  it('push without person JWT fails closed', async () => {
    const req = patientPush(randomUUID(), randomUUID(), '000000000000100:00001:dev-ps')
    const res = await createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    })
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ code: 'auth.person_session_required' })
  })

  it('push with matching person JWT succeeds', async () => {
    const req = patientPush(randomUUID(), randomUUID(), '000000000000110:00001:dev-ps')
    const res = await createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(req),
    })
    expect(res.status).toBe(200)
  })

  it('push with person JWT for a different device fails (person_device_mismatch)', async () => {
    const forged = await mintPersonSession({
      userId: TEST_MAIN_USER,
      siteId,
      deviceId: randomUUID(),
    })
    const res = await createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        [PERSON_SESSION_HEADER]: forged.token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ siteId, deviceId, changes: [] }),
    })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'auth.person_device_mismatch' })
  })

  it('push with person JWT for a different user fails (person_device_mismatch)', async () => {
    const forged = await mintPersonSession({
      userId: randomUUID(),
      siteId,
      deviceId,
    })
    const res = await createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        [PERSON_SESSION_HEADER]: forged.token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ siteId, deviceId, changes: [] }),
    })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'auth.person_device_mismatch' })
  })
})
