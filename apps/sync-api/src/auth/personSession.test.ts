import { afterEach, describe, expect, it } from 'vitest'
import { SignJWT } from 'jose'
import {
  mintPersonSession,
  renewPersonSession,
  verifyPersonSessionToken,
  PERSON_SESSION_MAX_AGE_SEC,
  PERSON_SESSION_TYP,
  PERSON_SESSION_TTL_SEC,
} from './personSession.js'

describe('personSession', () => {
  const prev = process.env.PERSON_SESSION_SECRET

  afterEach(() => {
    if (prev === undefined) delete process.env.PERSON_SESSION_SECRET
    else process.env.PERSON_SESSION_SECRET = prev
  })

  it('mints a JWT that verifies with the expected claims', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const { token, expiresAt } = await mintPersonSession({
      userId: '00000000-0000-4000-8000-0000000000a1',
      siteId: '00000000-0000-4000-8000-0000000000b1',
      deviceId: '00000000-0000-4000-8000-0000000000c1',
    })
    expect(token.split('.')).toHaveLength(3)
    const before = Math.floor(Date.now() / 1000)
    const claims = await verifyPersonSessionToken(token)
    expect(claims).toEqual({
      sub: '00000000-0000-4000-8000-0000000000a1',
      sid: '00000000-0000-4000-8000-0000000000b1',
      did: '00000000-0000-4000-8000-0000000000c1',
      typ: PERSON_SESSION_TYP,
      authTime: expect.any(Number),
      sessionEpoch: 0,
    })
    // Mint without inherited proof time IS the proof: auth_time is now.
    expect(Math.abs(claims!.authTime - before)).toBeLessThanOrEqual(2)
    const skewMs = Math.abs(expiresAt.getTime() - (Date.now() + PERSON_SESSION_TTL_SEC * 1000))
    expect(skewMs).toBeLessThan(5_000)
  })

  it('rejects a token signed with the wrong secret (sabotage)', async () => {
    // A foreign HS256 key must not verify: stolen device bearer + forged person JWT would pass the gate.
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const { token } = await mintPersonSession({
      userId: 'u1',
      siteId: 's1',
      deviceId: 'd1',
    })
    process.env.PERSON_SESSION_SECRET = 'attacker-forged-secret-32-characters'
    expect(await verifyPersonSessionToken(token)).toBeNull()
  })

  it('rejects an expired token', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const past = Date.now() - (PERSON_SESSION_TTL_SEC + 60) * 1000
    const { token } = await mintPersonSession({
      userId: 'u1',
      siteId: 's1',
      deviceId: 'd1',
      nowMs: past,
    })
    expect(await verifyPersonSessionToken(token)).toBeNull()
  })

  it('rejects a well-signed token that carries no auth_time — the ceiling could not be computed', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const nowSec = Math.floor(Date.now() / 1000)
    const legacy = await new SignJWT({ sid: 's1', did: 'd1', typ: PERSON_SESSION_TYP, sv: 0 })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('u1')
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(new TextEncoder().encode(process.env.PERSON_SESSION_SECRET))
    expect(await verifyPersonSessionToken(legacy)).toBeNull()
  })

  it('rejects a well-signed token that carries no sv — the live epoch could not be checked', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const nowSec = Math.floor(Date.now() / 1000)
    const legacy = await new SignJWT({
      sid: 's1',
      did: 'd1',
      typ: PERSON_SESSION_TYP,
      auth_time: nowSec,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('u1')
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 600)
      .sign(new TextEncoder().encode(process.env.PERSON_SESSION_SECRET))
    expect(await verifyPersonSessionToken(legacy)).toBeNull()
  })

  it('mints the sessionEpoch it was given', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const { token } = await mintPersonSession({
      userId: 'u1',
      siteId: 's1',
      deviceId: 'd1',
      sessionEpoch: 7,
    })
    expect((await verifyPersonSessionToken(token))?.sessionEpoch).toBe(7)
  })

  it('clamps a renewal near the ceiling to the ceiling, never one TTL past it', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const nowMs = Date.UTC(2026, 8, 14, 12, 0, 0)
    const nowSec = nowMs / 1000
    // 5 minutes of ceiling remain — less than one TTL, so exp must clamp to the ceiling.
    const authTimeSec = nowSec - (PERSON_SESSION_MAX_AGE_SEC - 5 * 60)
    const { expiresAt } = await mintPersonSession({
      userId: 'u1',
      siteId: 's1',
      deviceId: 'd1',
      nowMs,
      authTimeSec,
    })
    expect(expiresAt.getTime()).toBe((authTimeSec + 8 * 60 * 60) * 1000)
  })

  it('renews with the SAME auth_time and a fresh TTL', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const authTimeSec = Math.floor(Date.now() / 1000) - 3600
    const first = await mintPersonSession({ userId: 'u1', siteId: 's1', deviceId: 'd1', authTimeSec })
    const claims = await verifyPersonSessionToken(first.token)
    const renewed = await renewPersonSession(claims!)
    expect(renewed.ok).toBe(true)
    if (!renewed.ok) return
    const next = await verifyPersonSessionToken(renewed.session.token)
    expect(next).toMatchObject({ sub: 'u1', sid: 's1', did: 'd1', authTime: authTimeSec })
    const ttlMs = renewed.session.expiresAt.getTime() - Date.now()
    expect(ttlMs).toBeGreaterThan((20 * 60 - 5) * 1000)
    expect(ttlMs).toBeLessThanOrEqual(20 * 60 * 1000)
  })

  it('refuses to renew once the password proof is older than the ceiling (sabotage: no age check)', async () => {
    // Without this, a copied token pair would renew for the full device-bearer lifetime.
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const nowMs = Date.UTC(2026, 8, 14, 12, 0, 0)
    const claims = {
      sub: 'u1',
      sid: 's1',
      did: 'd1',
      typ: PERSON_SESSION_TYP,
      authTime: nowMs / 1000 - (8 * 60 * 60 - 30),
      sessionEpoch: 0,
    }
    expect(await renewPersonSession(claims, nowMs)).toEqual({
      ok: false,
      code: 'auth.reauthentication_required',
    })
    expect((await renewPersonSession({ ...claims, authTime: claims.authTime + 3600 }, nowMs)).ok).toBe(
      true,
    )
  })

  it('rejects garbage input', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    expect(await verifyPersonSessionToken('not.a.jwt')).toBeNull()
    expect(await verifyPersonSessionToken('')).toBeNull()
  })
})
