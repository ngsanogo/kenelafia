/**
 * Person-session scope sweep — against PostgreSQL and the REAL route table.
 *
 * The oracle does not come from a list of routes someone wrote: it walks `createApp(pool).routes`,
 * the table Hono actually dispatches, and sends every authenticated `/sync` and `/facility` route a
 * VALID device bearer with no person session. A route must answer `auth.person_session_required`
 * unless it is one of the reasoned exemptions — so a route added tomorrow without thought is caught
 * here, and so is an exemption that no longer names a route.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import type { FacilitySessionRenewResponse } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import {
  mintPersonSession,
  PERSON_SESSION_HEADER,
  PERSON_SESSION_MAX_AGE_SEC,
  verifyPersonSessionToken,
} from './personSession.js'
import { DEVICE_BEARER_ONLY_ROUTES } from './personSessionScope.js'
import { bootSyncApiFixture, syncAuthHeaders, TEST_MAIN_USER } from '../sync/testHelpers.js'

/** Routes of the facility group that sit BEFORE its auth gate: they mint the credentials. */
const UNAUTHENTICATED = new Set([
  'POST /api/v1/facility/login',
  'POST /api/v1/facility/join',
  'POST /api/v1/facility/mfa/complete',
  'POST /api/v1/facility/mfa/webauthn/begin',
])

describe('person-session scope', () => {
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

  function authenticatedRoutes(): { method: string; path: string }[] {
    const seen = new Set<string>()
    const routes: { method: string; path: string }[] = []
    for (const r of createApp(pool).routes) {
      if (r.method === 'ALL') continue // middleware
      if (!/^\/api\/v1\/(sync|facility)\//.test(r.path)) continue
      const key = `${r.method} ${r.path}`
      if (UNAUTHENTICATED.has(key) || seen.has(key)) continue
      seen.add(key)
      routes.push({ method: r.method, path: r.path })
    }
    return routes
  }

  async function callWithoutPerson(method: string, path: string): Promise<Response> {
    const concrete = path.replace(/:[A-Za-z]+/g, () => randomUUID())
    return createApp(pool).request(concrete, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
    })
  }

  it('refuses every authenticated route without a person session, except the reasoned exemptions', async () => {
    const routes = authenticatedRoutes()
    // A sweep that found a handful of routes is not looking where it thinks (TESTING §2.4).
    expect(routes.length, 'route table walk found too few routes').toBeGreaterThan(20)

    const exempt = new Set(DEVICE_BEARER_ONLY_ROUTES.map((r) => `${r.method} ${r.path}`))
    const wronglyOpen: string[] = []
    const wronglyGated: string[] = []
    for (const { method, path } of routes) {
      const res = await callWithoutPerson(method, path)
      const body = (await res.json().catch(() => ({}))) as { code?: string }
      const gated = res.status === 401 && body.code === 'auth.person_session_required'
      const key = `${method} ${path}`
      if (exempt.has(key) && gated) wronglyGated.push(key)
      if (!exempt.has(key) && !gated) wronglyOpen.push(`${key} → ${res.status} ${body.code ?? ''}`)
    }
    expect(wronglyOpen, 'reachable on a device bearer alone').toEqual([])
    expect(wronglyGated, 'exempt but refused').toEqual([])
  })

  it('names only routes that exist — a stale exemption fails instead of lingering', () => {
    const real = new Set(authenticatedRoutes().map((r) => `${r.method} ${r.path}`))
    const stale = DEVICE_BEARER_ONLY_ROUTES.map((r) => `${r.method} ${r.path}`).filter(
      (key) => !real.has(key),
    )
    expect(stale).toEqual([])
  })

  it('serves the clinical pull and the review queue once the person session is present (#12, #14)', async () => {
    const pull = await createApp(pool).request('/api/v1/sync/entities/Patient', {
      headers: syncAuthHeaders(token, personSession),
    })
    expect(pull.status).toBe(200)
    expect(await pull.json()).toMatchObject({ entities: expect.any(Array) })

    // The review queue needs `admin:sync`; the main fixture user is a Physician. The point here is
    // that the refusal is the ROLE, not the session: the scope let the request through.
    const review = await createApp(pool).request(`/api/v1/sync/review/${randomUUID()}`, {
      method: 'DELETE',
      headers: syncAuthHeaders(token, personSession),
    })
    expect(review.status).toBe(403)
    expect(await review.json()).toMatchObject({ code: 'auth.role_required' })
  })

  it('renews a live session with the same auth_time, and the renewed token opens the pull', async () => {
    const authTimeSec = Math.floor(Date.now() / 1000) - 3600
    // Minted ten minutes ago, so half its TTL is gone and the renewal visibly moves the expiry.
    const aged = await mintPersonSession({
      userId: TEST_MAIN_USER,
      siteId,
      deviceId,
      authTimeSec,
      nowMs: Date.now() - 10 * 60 * 1000,
    })
    const res = await createApp(pool).request('/api/v1/facility/session/renew', {
      method: 'POST',
      headers: syncAuthHeaders(token, aged.token),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as FacilitySessionRenewResponse
    expect(body.personSession).not.toBe(aged.token)
    expect(await verifyPersonSessionToken(body.personSession)).toMatchObject({
      sub: TEST_MAIN_USER,
      sid: siteId,
      did: deviceId,
      authTime: authTimeSec,
    })
    expect(Date.parse(body.personSessionExpiresAt)).toBeGreaterThan(aged.expiresAt.getTime())

    const pull = await createApp(pool).request('/api/v1/sync/entities/Patient', {
      headers: syncAuthHeaders(token, body.personSession),
    })
    expect(pull.status).toBe(200)
  })

  it('cannot revive a missing or foreign session, and refuses past the ceiling', async () => {
    const none = await createApp(pool).request('/api/v1/facility/session/renew', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(none.status).toBe(401)
    expect(await none.json()).toMatchObject({ code: 'auth.person_session_required' })

    const foreign = await mintPersonSession({ userId: randomUUID(), siteId, deviceId })
    const mismatch = await createApp(pool).request('/api/v1/facility/session/renew', {
      method: 'POST',
      headers: syncAuthHeaders(token, foreign.token),
    })
    expect(mismatch.status).toBe(403)
    expect(await mismatch.json()).toMatchObject({ code: 'auth.person_device_mismatch' })

    // Still valid for a few minutes, but its password proof is ~8 h old: only the password continues.
    const old = await mintPersonSession({
      userId: TEST_MAIN_USER,
      siteId,
      deviceId,
      authTimeSec: Math.floor(Date.now() / 1000) - (PERSON_SESSION_MAX_AGE_SEC - 45),
    })
    const tooOld = await createApp(pool).request('/api/v1/facility/session/renew', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, [PERSON_SESSION_HEADER]: old.token },
    })
    expect(tooOld.status).toBe(401)
    expect(await tooOld.json()).toMatchObject({ code: 'auth.reauthentication_required' })
  })
})
