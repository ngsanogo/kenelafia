import { afterEach, describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import {
  mintPersonSession,
  requireFreshAuth,
  STEP_UP_MAX_AGE_SEC,
  verifyPersonSessionToken,
} from './personSession.js'

async function runStepUp(
  claims: NonNullable<Awaited<ReturnType<typeof verifyPersonSessionToken>>>,
): Promise<Response> {
  const app = new Hono()
  app.get('/x', (c) => {
    const refused = requireFreshAuth(c, claims)
    if (refused) return refused
    return c.json({ ok: true })
  })
  return app.request('/x')
}

describe('requireFreshAuth (step-up)', () => {
  const prev = process.env.PERSON_SESSION_SECRET

  afterEach(() => {
    if (prev === undefined) delete process.env.PERSON_SESSION_SECRET
    else process.env.PERSON_SESSION_SECRET = prev
  })

  it('allows a password proof younger than the step-up window', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const { token } = await mintPersonSession({
      userId: '00000000-0000-4000-8000-0000000000a1',
      siteId: '00000000-0000-4000-8000-0000000000b1',
      deviceId: '00000000-0000-4000-8000-0000000000c1',
    })
    const claims = await verifyPersonSessionToken(token)
    expect(claims).not.toBeNull()
    const res = await runStepUp(claims!)
    expect(res.status).toBe(200)
  })

  it('refuses when the password proof is older than STEP_UP_MAX_AGE_SEC', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const oldAuth = Math.floor(Date.now() / 1000) - (STEP_UP_MAX_AGE_SEC + 30)
    const { token } = await mintPersonSession({
      userId: '00000000-0000-4000-8000-0000000000a1',
      siteId: '00000000-0000-4000-8000-0000000000b1',
      deviceId: '00000000-0000-4000-8000-0000000000c1',
      authTimeSec: oldAuth,
    })
    const claims = await verifyPersonSessionToken(token)
    expect(claims).not.toBeNull()
    const refused = await runStepUp(claims!)
    expect(refused.status).toBe(401)
    const body = (await refused.json()) as { type?: string; title?: string }
    expect(String(body.type ?? '') + String(body.title ?? '')).toMatch(/step|password|Confirm/i)
  })

  it('pins the step-up window (silent lengthening cannot land)', () => {
    expect(STEP_UP_MAX_AGE_SEC).toBe(15 * 60)
  })
})
