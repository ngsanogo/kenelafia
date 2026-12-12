import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  type KeyObject,
} from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type pg from 'pg'
import { createApp } from '../app.js'
import { requirePayloadKeyring } from '../config.js'
import { encryptField } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { generateTotpSecret, totpCode } from '../mfa/totp.js'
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

interface Person {
  siteId: string
  userId: string
  request(method: string, path: string, body?: unknown): Promise<Response>
}

/** A nurse signed in on a workstation, the password just proven and no second factor yet. */
async function signedInPerson(): Promise<Person> {
  const { siteId } = await seedSignedInSite(pool)
  const userId = randomUUID()
  const session = await bindDeviceToRole(pool, siteId, randomUUID(), userId, 'Nurse')
  return {
    siteId,
    userId,
    request: async (method, path, body) =>
      createApp(pool).request(`/api/v1/facility/mfa${path}`, {
        method,
        headers: syncAuthHeaders(session.token, session.personSession, {
          'Content-Type': 'application/json',
        }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
  }
}

/** Gives the person an authenticator app, and returns its secret. */
async function withApp({ siteId, userId }: Person): Promise<string> {
  const secret = generateTotpSecret()
  await withTenant(pool, siteId, (client) =>
    client.query(
      `UPDATE facility_users SET totp_secret_enc = $3, totp_enrolled_at = now()
        WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId, encryptField(requirePayloadKeyring(), siteId, secret)],
    ),
  )
  return secret
}

interface Passkey {
  id: string
  privateKey: KeyObject
  /** The signature counter: an authenticator raises it at each use, and the server refuses a repeat. */
  uses: number
}

/** Gives the person a passkey held by this test, and returns it. */
async function withPasskey({ siteId, userId }: Person): Promise<Passkey> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { x, y } = publicKey.export({ format: 'jwk' })
  // The COSE form of an ES256 key (RFC 9053): {1: 2, 3: -7, -1: 1, -2: x, -3: y}.
  const cose = Buffer.concat([
    Buffer.from('a5010203262001215820', 'hex'),
    Buffer.from(x ?? '', 'base64url'),
    Buffer.from('225820', 'hex'),
    Buffer.from(y ?? '', 'base64url'),
  ])
  const id = randomBytes(32).toString('base64url')
  await withTenant(pool, siteId, (client) =>
    client.query(
      `INSERT INTO facility_webauthn_credentials
         (id, site_id, user_id, credential_id, public_key, counter, transports, backed_up)
       VALUES ($1, $2, $3, $4, $5, 0, '{}', false)`,
      [randomUUID(), siteId, userId, id, cose],
    ),
  )
  return { id, privateKey, uses: 0 }
}

/** What the browser returns once the person has unlocked `passkey` for `challenge`. */
function assertion(passkey: Passkey, challenge: string) {
  const clientData = Buffer.from(
    JSON.stringify({ type: 'webauthn.get', challenge, origin: 'https://app.example' }),
  )
  const counter = Buffer.alloc(4)
  counter.writeUInt32BE(++passkey.uses)
  // 0x05: the person was present, and verified.
  const authenticatorData = Buffer.concat([
    createHash('sha256').update('app.example').digest(),
    Buffer.from([0x05]),
    counter,
  ])
  const signed = Buffer.concat([authenticatorData, createHash('sha256').update(clientData).digest()])
  return {
    id: passkey.id,
    rawId: passkey.id,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: clientData.toString('base64url'),
      authenticatorData: authenticatorData.toString('base64url'),
      signature: sign('sha256', signed, passkey.privateKey).toString('base64url'),
    },
  }
}

async function proofBy(person: Person, passkey: Passkey) {
  const res = await person.request('POST', '/webauthn/prove/begin')
  expect(res.status).toBe(200)
  const { options } = (await res.json()) as { options: { challenge: string } }
  return {
    webauthn: {
      challenge: options.challenge,
      response: assertion(passkey, options.challenge),
    },
  }
}

async function codeOf(res: Response): Promise<string> {
  return ((await res.json()) as { code: string }).code
}

async function passkeysOf(person: Person): Promise<string[]> {
  const res = await person.request('GET', '/webauthn/credentials')
  const { credentials } = (await res.json()) as { credentials: { credentialId: string }[] }
  return credentials.map((credential) => credential.credentialId)
}

async function journalOf({ siteId, userId }: Person): Promise<string[]> {
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{ action: string }>(
      `SELECT action FROM access_audit
        WHERE site_id = $1 AND user_id = $2 AND action LIKE 'mfa.%' ORDER BY at`,
      [siteId, userId],
    )
    return rows.map((row) => row.action)
  })
}

describe('changing a second factor takes the one already held (PostgreSQL)', () => {
  it('adds a passkey beside an authenticator app only with a code from it', async () => {
    const person = await signedInPerson()
    const secret = await withApp(person)

    const bare = await person.request('POST', '/webauthn/register/begin', {})
    expect(bare.status).toBe(401)
    expect(await codeOf(bare)).toBe('auth.mfa_invalid')
    const wrong = await person.request('POST', '/webauthn/register/begin', { currentCode: '000000' })
    expect(await codeOf(wrong)).toBe('auth.mfa_invalid')

    const proven = await person.request('POST', '/webauthn/register/begin', {
      currentCode: totpCode(secret),
    })
    expect(proven.status).toBe(200)
  })

  it('adds an authenticator app or a second passkey beside a passkey only with that passkey', async () => {
    const person = await signedInPerson()
    const passkey = await withPasskey(person)

    for (const path of ['/setup', '/webauthn/register/begin']) {
      const bare = await person.request('POST', path, {})
      expect(await codeOf(bare)).toBe('auth.mfa_invalid')
      const stranger = await withPasskey(await signedInPerson())
      const other = await person.request('POST', path, await proofBy(person, stranger))
      expect(await codeOf(other)).toBe('auth.webauthn_failed')
      const proven = await person.request('POST', path, await proofBy(person, passkey))
      expect(proven.status).toBe(200)
    }
  })

  it('answers one proof with one change: the same passkey answer is not taken twice', async () => {
    const person = await signedInPerson()
    const proof = await proofBy(person, await withPasskey(person))
    expect((await person.request('POST', '/setup', proof)).status).toBe(200)
    expect(await codeOf(await person.request('POST', '/setup', proof))).toBe('auth.webauthn_failed')
  })

  it('removes a passkey only with a proof, and journals it', async () => {
    const person = await signedInPerson()
    const kept = await withPasskey(person)
    const lost = await withPasskey(person)
    const path = `/webauthn/credentials/${lost.id}`

    expect(await codeOf(await person.request('DELETE', path, {}))).toBe('auth.mfa_invalid')
    expect(await passkeysOf(person)).toEqual([kept.id, lost.id])

    expect((await person.request('DELETE', path, await proofBy(person, kept))).status).toBe(200)
    expect(await passkeysOf(person)).toEqual([kept.id])
    expect(await journalOf(person)).toEqual(['mfa.passkey-remove'])
  })

  it('keeps the last second factor while the facility requires one', async () => {
    const person = await signedInPerson()
    const passkey = await withPasskey(person)
    const path = `/webauthn/credentials/${passkey.id}`
    await pool.query(
      `UPDATE sites SET security_settings = security_settings || '{"mfaMandatory":true}'::jsonb
        WHERE id = $1`,
      [person.siteId],
    )
    const refused = await person.request('DELETE', path, await proofBy(person, passkey))
    expect(await codeOf(refused)).toBe('security.mfa_site_required')
    expect(await passkeysOf(person)).toEqual([passkey.id])

    await pool.query(
      `UPDATE sites SET security_settings = security_settings || '{"mfaMandatory":false}'::jsonb
        WHERE id = $1`,
      [person.siteId],
    )
    expect((await person.request('DELETE', path, await proofBy(person, passkey))).status).toBe(200)
    expect(await passkeysOf(person)).toEqual([])
  })

  it('asks nothing more than the password of a person with no second factor', async () => {
    const person = await signedInPerson()
    expect((await person.request('POST', '/webauthn/register/begin', {})).status).toBe(200)
    expect((await person.request('POST', '/setup', {})).status).toBe(200)
  })
})
