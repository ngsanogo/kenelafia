/**
 * Facility WebAuthn / passkeys beside TOTP. RP ID and origin from env; missing either → refuse
 * (never guess a hostname).
 */

import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticatorTransport,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { withTenant } from '../db/db.js'
import { hashToken } from '../auth/auth.js'
import { isPlainObject } from '../runtime/body.js'
import { auditMfa } from './service/audit.js'

const CHALLENGE_TTL_MS = 5 * 60 * 1000

/** A passkey's answer to a challenge of ours, as it came from the browser: not yet verified. */
export interface PasskeyAnswer {
  challenge: string
  response: AuthenticationResponseJSON
}

/** The answer in a request body, or undefined when the field does not hold one. */
export function passkeyAnswerField(value: unknown): PasskeyAnswer | undefined {
  if (!isPlainObject(value) || typeof value.challenge !== 'string' || !isPlainObject(value.response)) {
    return undefined
  }
  // The library checks every field of the response; here it is only known to be an object.
  return {
    challenge: value.challenge,
    response: value.response as unknown as AuthenticationResponseJSON,
  }
}

export type WebAuthnRp = { rpID: string; rpName: string; origin: string }

export function resolveWebAuthnRp(): WebAuthnRp | null {
  const rpID = process.env.WEBAUTHN_RP_ID?.trim()
  const origin = process.env.WEBAUTHN_ORIGIN?.trim()
  if (!rpID || !origin) return null
  return { rpID, rpName: 'Kenelafia', origin }
}

function challengeHash(challenge: string): string {
  return hashToken(challenge)
}

async function storeChallenge(
  pool: pg.Pool,
  input: {
    siteId: string
    userId: string
    challenge: string
    purpose: 'register' | 'authenticate'
  },
): Promise<void> {
  const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS)
  await withTenant(pool, input.siteId, async (client) => {
    await client.query(`DELETE FROM facility_webauthn_challenges WHERE expires_at < now()`)
    await client.query(
      `INSERT INTO facility_webauthn_challenges (challenge_hash, site_id, user_id, purpose, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [challengeHash(input.challenge), input.siteId, input.userId, input.purpose, expiresAt],
    )
  })
}

async function consumeChallenge(
  pool: pg.Pool,
  input: {
    siteId: string
    userId: string
    challenge: string
    purpose: 'register' | 'authenticate'
  },
): Promise<boolean> {
  return withTenant(pool, input.siteId, async (client) => {
    const { rowCount } = await client.query(
      `DELETE FROM facility_webauthn_challenges
       WHERE challenge_hash = $1 AND site_id = $2 AND user_id = $3 AND purpose = $4
         AND expires_at > now()`,
      [challengeHash(input.challenge), input.siteId, input.userId, input.purpose],
    )
    return (rowCount ?? 0) > 0
  })
}

/**
 * Starts a passkey registration. The browser or the phone stores the passkey under the account's
 * username and name, read here rather than passed in; the account id is only its handle.
 */
export async function beginWebAuthnRegistration(
  pool: pg.Pool,
  input: { siteId: string; userId: string },
): Promise<
  | { ok: true; options: PublicKeyCredentialCreationOptionsJSON }
  | { ok: false; code: 'auth.webauthn_unavailable' | 'user.not_found' }
> {
  const rp = resolveWebAuthnRp()
  if (!rp) return { ok: false, code: 'auth.webauthn_unavailable' }

  const { account, existing } = await withTenant(pool, input.siteId, async (client) => {
    const accounts = await client.query<{ username: string; name: string }>(
      `SELECT username, name FROM facility_users WHERE site_id = $1 AND user_id = $2`,
      [input.siteId, input.userId],
    )
    const { rows } = await client.query<{ credential_id: string; transports: string[] }>(
      `SELECT credential_id, transports FROM facility_webauthn_credentials
       WHERE site_id = $1 AND user_id = $2`,
      [input.siteId, input.userId],
    )
    return { account: accounts.rows[0], existing: rows }
  })
  if (!account) return { ok: false, code: 'user.not_found' }

  const options = await generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpID,
    userName: account.username,
    userDisplayName: account.name,
    userID: new TextEncoder().encode(input.userId),
    attestationType: 'none',
    excludeCredentials: existing.map((row) => ({
      id: row.credential_id,
      transports: row.transports as AuthenticatorTransport[],
    })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required',
    },
  })

  await storeChallenge(pool, {
    siteId: input.siteId,
    userId: input.userId,
    challenge: options.challenge,
    purpose: 'register',
  })
  return { ok: true, options }
}

export async function finishWebAuthnRegistration(
  pool: pg.Pool,
  input: {
    siteId: string
    userId: string
    deviceId: string
    response: RegistrationResponseJSON
    challenge: string
  },
): Promise<
  | { ok: true; credentialId: string }
  | { ok: false; code: 'auth.webauthn_failed' | 'auth.webauthn_unavailable' }
> {
  const rp = resolveWebAuthnRp()
  if (!rp) return { ok: false, code: 'auth.webauthn_unavailable' }

  if (typeof input.challenge !== 'string' || input.challenge.length === 0) {
    return { ok: false, code: 'auth.webauthn_failed' }
  }
  const consumed = await consumeChallenge(pool, {
    siteId: input.siteId,
    userId: input.userId,
    challenge: input.challenge,
    purpose: 'register',
  })
  if (!consumed) return { ok: false, code: 'auth.webauthn_failed' }

  let verification
  try {
    verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: input.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    })
  } catch {
    return { ok: false, code: 'auth.webauthn_failed' }
  }
  if (!verification.verified || !verification.registrationInfo) {
    return { ok: false, code: 'auth.webauthn_failed' }
  }

  const { credential, credentialBackedUp } = verification.registrationInfo
  const id = randomUuidV4()
  await withTenant(pool, input.siteId, async (client) => {
    await client.query(
      `INSERT INTO facility_webauthn_credentials
         (id, site_id, user_id, credential_id, public_key, counter, transports, backed_up)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        input.siteId,
        input.userId,
        credential.id,
        Buffer.from(credential.publicKey),
        credential.counter,
        credential.transports ?? [],
        credentialBackedUp,
      ],
    )
    await auditMfa(
      client,
      { siteId: input.siteId, actorUserId: input.userId, deviceId: input.deviceId },
      'mfa.passkey-add',
      input.userId,
    )
  })
  return { ok: true, credentialId: credential.id }
}

export async function beginWebAuthnAuthentication(
  pool: pg.Pool,
  input: { siteId: string; userId: string },
): Promise<
  | { ok: true; options: PublicKeyCredentialRequestOptionsJSON }
  | { ok: false; code: 'auth.webauthn_unavailable' | 'auth.webauthn_failed' }
> {
  const rp = resolveWebAuthnRp()
  if (!rp) return { ok: false, code: 'auth.webauthn_unavailable' }

  const existing = await withTenant(pool, input.siteId, async (client) => {
    const { rows } = await client.query<{ credential_id: string; transports: string[] }>(
      `SELECT credential_id, transports FROM facility_webauthn_credentials
       WHERE site_id = $1 AND user_id = $2`,
      [input.siteId, input.userId],
    )
    return rows
  })
  if (existing.length === 0) return { ok: false, code: 'auth.webauthn_failed' }

  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    userVerification: 'required',
    allowCredentials: existing.map((row) => ({
      id: row.credential_id,
      transports: row.transports as AuthenticatorTransport[],
    })),
  })

  await storeChallenge(pool, {
    siteId: input.siteId,
    userId: input.userId,
    challenge: options.challenge,
    purpose: 'authenticate',
  })
  return { ok: true, options }
}

export async function finishWebAuthnAuthentication(
  pool: pg.Pool,
  input: {
    siteId: string
    userId: string
    response: AuthenticationResponseJSON
    challenge: string
  },
): Promise<{ ok: true } | { ok: false; code: 'auth.webauthn_failed' | 'auth.webauthn_unavailable' }> {
  const rp = resolveWebAuthnRp()
  if (!rp) return { ok: false, code: 'auth.webauthn_unavailable' }

  const consumed = await consumeChallenge(pool, {
    siteId: input.siteId,
    userId: input.userId,
    challenge: input.challenge,
    purpose: 'authenticate',
  })
  if (!consumed) return { ok: false, code: 'auth.webauthn_failed' }

  const cred = await withTenant(pool, input.siteId, async (client) => {
    const { rows } = await client.query<{
      credential_id: string
      public_key: Buffer
      counter: string
      transports: string[]
    }>(
      `SELECT credential_id, public_key, counter::text, transports
       FROM facility_webauthn_credentials
       WHERE site_id = $1 AND user_id = $2 AND credential_id = $3`,
      [input.siteId, input.userId, input.response.id],
    )
    return rows[0] ?? null
  })
  if (!cred) return { ok: false, code: 'auth.webauthn_failed' }

  let verification
  try {
    verification = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: input.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      credential: {
        id: cred.credential_id,
        publicKey: new Uint8Array(cred.public_key),
        counter: Number(cred.counter),
        transports: cred.transports,
      },
      requireUserVerification: true,
    })
  } catch {
    return { ok: false, code: 'auth.webauthn_failed' }
  }
  if (!verification.verified) return { ok: false, code: 'auth.webauthn_failed' }

  const newCounter = verification.authenticationInfo.newCounter
  await withTenant(pool, input.siteId, async (client) => {
    await client.query(
      `UPDATE facility_webauthn_credentials
       SET counter = $1, last_used_at = now()
       WHERE site_id = $2 AND user_id = $3 AND credential_id = $4`,
      [newCounter, input.siteId, input.userId, cred.credential_id],
    )
  })
  return { ok: true }
}

export async function listWebAuthnCredentials(
  pool: pg.Pool,
  input: { siteId: string; userId: string },
): Promise<
  Array<{ credentialId: string; backedUp: boolean; createdAt: string; lastUsedAt: string | null }>
> {
  return withTenant(pool, input.siteId, async (client) => {
    const { rows } = await client.query<{
      credential_id: string
      backed_up: boolean
      created_at: Date
      last_used_at: Date | null
    }>(
      `SELECT credential_id, backed_up, created_at, last_used_at
       FROM facility_webauthn_credentials
       WHERE site_id = $1 AND user_id = $2
       ORDER BY created_at ASC`,
      [input.siteId, input.userId],
    )
    return rows.map((r) => ({
      credentialId: r.credential_id,
      backedUp: r.backed_up,
      createdAt: r.created_at.toISOString(),
      lastUsedAt: r.last_used_at?.toISOString() ?? null,
    }))
  })
}

export async function userHasWebAuthn(pool: pg.Pool, siteId: string, userId: string): Promise<boolean> {
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM facility_webauthn_credentials
       WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    )
    return Number(rows[0]?.n ?? 0) > 0
  })
}

function randomUuidV4(): string {
  const bytes = randomBytes(16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export type PublicKeyCredentialCreationOptionsJSON = Awaited<
  ReturnType<typeof generateRegistrationOptions>
>
export type PublicKeyCredentialRequestOptionsJSON = Awaited<
  ReturnType<typeof generateAuthenticationOptions>
>
export type { AuthenticationResponseJSON, RegistrationResponseJSON }
