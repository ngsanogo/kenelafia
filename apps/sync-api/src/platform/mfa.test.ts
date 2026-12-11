/**
 * Platform-operator MFA: enroll-on-first-login when required, then verify; session only after code.
 */
import type pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { requirePayloadKeyring } from '../config.js'
import { encryptField } from '../crypto/payloadCrypto.js'
import { generateTotpSecret, totpCode } from '../mfa/totp.js'
import { loginRateLimiter } from '../runtime/rateLimit.js'
import { assertPlatformOperatorMfaConfig, PLATFORM_CRYPTO_SITE } from './mfa.js'
import { openTestPool, TEST_PLATFORM_PASS } from '../sync/testHelpers.js'

const PASSWORD = TEST_PLATFORM_PASS
const USERNAME = 'platform'
const WRONG_CODE = '000000'

let pool: pg.Pool
let prevRequired: string | undefined

beforeAll(async () => {
  prevRequired = process.env.PLATFORM_OPERATOR_MFA_REQUIRED
  process.env.PLATFORM_OPERATOR_MFA_REQUIRED = 'true'
  pool = await openTestPool()
})

afterAll(async () => {
  if (prevRequired === undefined) delete process.env.PLATFORM_OPERATOR_MFA_REQUIRED
  else process.env.PLATFORM_OPERATOR_MFA_REQUIRED = prevRequired
  if (pool) {
    await clearMfa()
    await pool.end()
  }
})

beforeEach(async () => {
  loginRateLimiter.reset()
  await clearMfa()
})

async function clearMfa(): Promise<void> {
  await pool.query(
    `UPDATE platform_operators
        SET totp_secret_enc = NULL, totp_enrolled_at = NULL, totp_last_counter = NULL,
            totp_pending_secret_enc = NULL, totp_pending_at = NULL
      WHERE LOWER(username) = $1`,
    [USERNAME.toLowerCase()],
  )
  await pool.query(
    `DELETE FROM platform_operator_mfa_challenges
      WHERE operator_id IN (SELECT id FROM platform_operators WHERE LOWER(username) = $1)`,
    [USERNAME.toLowerCase()],
  )
}

async function post(path: string, body: unknown): Promise<Response> {
  return createApp(pool).request(`/api/v1/platform${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function seedEnrolled(secret: string): Promise<void> {
  await pool.query(
    `UPDATE platform_operators
        SET totp_secret_enc = $2, totp_enrolled_at = now(), totp_last_counter = NULL,
            totp_pending_secret_enc = NULL, totp_pending_at = NULL
      WHERE LOWER(username) = $1`,
    [USERNAME.toLowerCase(), encryptField(requirePayloadKeyring(), PLATFORM_CRYPTO_SITE, secret)],
  )
}

describe('platform operator MFA', () => {
  it('forces enrollment on first login when required, then mints a session after the code', async () => {
    const login = await post('/login', { username: USERNAME, password: PASSWORD })
    expect(login.status).toBe(401)
    const challenge = (await login.json()) as {
      code: string
      mfaTicket?: string
      totpSecret?: string
    }
    expect(challenge.code).toBe('auth.mfa_enrollment_required')
    expect(challenge.mfaTicket).toBeTruthy()
    expect(challenge.totpSecret).toMatch(/^[A-Z2-7]+$/)

    const done = await post('/mfa/complete', {
      ticket: challenge.mfaTicket,
      code: totpCode(challenge.totpSecret!),
    })
    expect(done.status).toBe(200)
    const body = (await done.json()) as { token: string; username: string }
    expect(body.token.length).toBeGreaterThan(20)
    expect(body.username.toLowerCase()).toBe(USERNAME.toLowerCase())
  })

  it('requires a TOTP after enrollment; wrong codes do not mint a session', async () => {
    const secret = generateTotpSecret()
    await seedEnrolled(secret)

    const login = await post('/login', { username: USERNAME, password: PASSWORD })
    expect(login.status).toBe(401)
    const challenge = (await login.json()) as { code: string; mfaTicket?: string }
    expect(challenge.code).toBe('auth.mfa_required')
    expect(challenge.mfaTicket).toBeTruthy()

    const wrong = await post('/mfa/complete', { ticket: challenge.mfaTicket, code: WRONG_CODE })
    expect(wrong.status).toBe(401)
    expect(((await wrong.json()) as { code: string }).code).toBe('auth.mfa_invalid')

    const ok = await post('/mfa/complete', {
      ticket: challenge.mfaTicket,
      code: totpCode(secret),
    })
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { token: string }).token.length).toBeGreaterThan(20)
  })

  it('password alone still signs in when MFA is not required and nothing is enrolled', async () => {
    process.env.PLATFORM_OPERATOR_MFA_REQUIRED = 'false'
    try {
      const login = await post('/login', { username: USERNAME, password: PASSWORD })
      expect(login.status).toBe(200)
      expect(((await login.json()) as { token: string }).token.length).toBeGreaterThan(20)
    } finally {
      process.env.PLATFORM_OPERATOR_MFA_REQUIRED = 'true'
    }
  })
})

describe('assertPlatformOperatorMfaConfig', () => {
  const keys = ['NODE_ENV', 'PLATFORM_OPERATOR_MFA_REQUIRED'] as const
  const prev: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const k of keys) prev[k] = process.env[k]
  })
  afterEach(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
  })

  it('allows MFA off outside production', () => {
    delete process.env.NODE_ENV
    process.env.PLATFORM_OPERATOR_MFA_REQUIRED = 'false'
    expect(() => assertPlatformOperatorMfaConfig()).not.toThrow()
  })

  it('refuses MFA off under NODE_ENV=production', () => {
    process.env.NODE_ENV = 'production'
    process.env.PLATFORM_OPERATOR_MFA_REQUIRED = 'false'
    expect(() => assertPlatformOperatorMfaConfig()).toThrow(/NODE_ENV=production/)
  })

  it('allows MFA required (default) under production', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.PLATFORM_OPERATOR_MFA_REQUIRED
    expect(() => assertPlatformOperatorMfaConfig()).not.toThrow()
  })
})
