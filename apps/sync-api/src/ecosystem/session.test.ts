import { describe, expect, it } from 'vitest'
import { SignJWT } from 'jose'
import { mintPersonSession } from '../auth/personSession.js'
import { mintEcosystemSession, verifyEcosystemSessionToken } from './session.js'

describe('ecosystem session', () => {
  it('accepts its own token and refuses a facility person token', async () => {
    const minted = await mintEcosystemSession('person-1', 3)
    const claims = await verifyEcosystemSessionToken(minted.token)
    expect(claims?.sub).toBe('person-1')
    expect(claims?.sessionEpoch).toBe(3)

    const facility = await mintPersonSession({
      userId: 'user-1',
      siteId: 'site-1',
      deviceId: 'device-1',
    })
    expect(await verifyEcosystemSessionToken(facility.token)).toBeNull()
  })

  it('refuses a token signed with another secret', async () => {
    const forged = await new SignJWT({ typ: 'ecosystem_person', sv: 0 })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('person-1')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('attacker-forged-secret-32-characters'))
    expect(await verifyEcosystemSessionToken(forged)).toBeNull()
  })

  it('refuses a well-signed token without sv', async () => {
    process.env.PERSON_SESSION_SECRET = 'unit-person-session-secret-32-chars!'
    const forged = await new SignJWT({ typ: 'ecosystem_person' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('person-1')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(process.env.PERSON_SESSION_SECRET))
    expect(await verifyEcosystemSessionToken(forged)).toBeNull()
  })
})
