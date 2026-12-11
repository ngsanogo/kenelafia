/**
 * After MFA secret rekey and retiring the old key generation, a TOTP code must still sign in
 * through the real routes (rewritten columns alone are not enough).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { hashPassword } from '@kenelafia/api-contract'
import type { FacilityLoginResponse } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { createPool, databaseUrl, runMigrations, withTenant } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import {
  type PayloadKeyring,
  decryptField,
  encryptField,
  singleKeyring,
} from '../crypto/payloadCrypto.js'
import { rekeySite } from '../crypto/payloadRekey.js'
import { loginRateLimiter } from '../runtime/rateLimit.js'
import { generateTotpSecret, totpCode } from './totp.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const SECRET_G1 = 'mfa-rekey-generation-one-secret-min32!!'
const SECRET_G2 = 'mfa-rekey-generation-two-secret-min32!!'
const KEYRING_G1: PayloadKeyring = singleKeyring(SECRET_G1)
const KEYRING_G2: PayloadKeyring = {
  current: { generation: 2, secret: SECRET_G2 },
  previous: new Map([[1, SECRET_G1]]),
}
const KEYRING_G2_ONLY: PayloadKeyring = {
  current: { generation: 2, secret: SECRET_G2 },
  previous: new Map(),
}
const PASSWORD = 'MfaRekeyPass2026!'
const ENV_KEYS = [
  'SYNC_PAYLOAD_SECRET',
  'SYNC_PAYLOAD_KEY_GENERATION',
  'SYNC_PAYLOAD_SECRET_PREVIOUS',
] as const

/** Point the service at one keyring, the way an operator's `.env.prod` edit does. */
function useKeyring(generation: 1 | 2, previous: string): void {
  process.env.SYNC_PAYLOAD_SECRET = generation === 1 ? SECRET_G1 : SECRET_G2
  process.env.SYNC_PAYLOAD_KEY_GENERATION = String(generation)
  process.env.SYNC_PAYLOAD_SECRET_PREVIOUS = previous
}

describe('key rotation of second-factor secrets (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}
  const siteId = `mfa-rekey-${randomUUID().slice(0, 8)}`

  beforeAll(async () => {
    for (const key of ENV_KEYS) saved[key] = process.env[key]
    process.env.DATABASE_URL = TEST_DB
    process.env.SYNC_ENROLL_SECRET ??= 'test-enroll-secret-32-characters-long'
    useKeyring(1, '')
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, security_settings)
       VALUES ($1, 'MFA rekey', 'MRK', 'active', '{"recoveryKeyEnabled":true,"mfaNewDeviceEnabled":true}')`,
      [siteId],
    )
  })

  afterAll(async () => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    if (!pool) return
    await pool.query('DELETE FROM mfa_challenges WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM device_mfa_trust WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM login_attempts WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM devices WHERE site_id = $1', [siteId])
    await pool.query('DELETE FROM facility_users WHERE site_id = $1', [siteId])
    await pool.end()
  })

  async function newUser(): Promise<{ userId: string; username: string }> {
    const userId = randomUUID()
    const username = `mrk-${randomUUID().slice(0, 10)}`
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, $3, 'Rekey Person', 'Physician', $4)`,
      [siteId, userId, username, JSON.stringify(await hashPassword(PASSWORD))],
    )
    return { userId, username }
  }

  async function stored(userId: string): Promise<{ active: string | null; pending: string | null }> {
    const { rows } = await pool.query<{ active: string | null; pending: string | null }>(
      `SELECT totp_secret_enc AS active, totp_pending_secret_enc AS pending
         FROM facility_users WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    )
    return rows[0]
  }

  it('re-seals every secret, and a code still signs in once the old secret is retired', async () => {
    const app = createApp(pool)
    const login = (username: string) =>
      app.request('/api/v1/facility/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, username, password: PASSWORD, deviceId: randomUUID() }),
      })
    const complete = (ticket: string, code: string) =>
      app.request('/api/v1/facility/mfa/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket, code }),
      })

    const enrolled = await newUser()
    const secret = generateTotpSecret()
    const candidate = generateTotpSecret()
    await pool.query(
      `UPDATE facility_users
          SET totp_secret_enc = $3, totp_enrolled_at = now(), totp_pending_secret_enc = $4, totp_pending_at = now()
        WHERE site_id = $1 AND user_id = $2`,
      [
        siteId,
        enrolled.userId,
        encryptField(KEYRING_G1, siteId, secret),
        encryptField(KEYRING_G1, siteId, candidate),
      ],
    )
    loginRateLimiter.reset()
    const newcomer = await newUser()
    const inFlight = (await (await login(newcomer.username)).json()) as {
      code: string
      mfaTicket: string
      totpSecret: string
    }
    expect(inFlight.code).toBe('auth.mfa_enrollment_required')
    const before = await stored(enrolled.userId)
    // Without rekey, retiring generation 1 leaves the secret unreadable.
    expect(() => decryptField(KEYRING_G2_ONLY, siteId, before.active)).toThrow(
      /No secret for payload key generation 1/,
    )

    useKeyring(2, `1:${SECRET_G1}`)
    const report = await withTenant(pool, siteId, (client) => rekeySite(client, KEYRING_G2, siteId))
    expect(report.unreadable).toBe(0)
    expect(report.converted).toBeGreaterThanOrEqual(3)
    const after = await stored(enrolled.userId)
    expect(after.active?.startsWith('v1.k2:')).toBe(true)
    expect(after.pending?.startsWith('v1.k2:')).toBe(true)
    expect(decryptField(KEYRING_G2_ONLY, siteId, after.active)).toBe(secret)
    expect(decryptField(KEYRING_G2_ONLY, siteId, after.pending)).toBe(candidate)
    const ticketRows = await pool.query<{ pending: string }>(
      `SELECT pending_secret_enc AS pending FROM mfa_challenges WHERE site_id = $1 AND user_id = $2`,
      [siteId, newcomer.userId],
    )
    expect(ticketRows.rows[0].pending.startsWith('v1.k2:')).toBe(true)
    const again = await withTenant(pool, siteId, (client) => rekeySite(client, KEYRING_G2, siteId))
    expect(again.converted).toBe(0)

    useKeyring(2, '')
    loginRateLimiter.reset()
    const challenge = (await (await login(enrolled.username)).json()) as {
      code: string
      mfaTicket: string
    }
    expect(challenge.code).toBe('auth.mfa_required')
    const signedIn = await complete(challenge.mfaTicket, totpCode(secret))
    expect(signedIn.status).toBe(200)
    expect(((await signedIn.json()) as FacilityLoginResponse).mfaTrustToken).toBeTruthy()
    expect((await complete(inFlight.mfaTicket, totpCode(inFlight.totpSecret))).status).toBe(200)
  })

  it('counts a secret sealed under a generation nobody holds, instead of skipping it', async () => {
    const lost = await newUser()
    const foreign: PayloadKeyring = singleKeyring('a-generation-nobody-holds-any-more!!')
    const sealed = encryptField(
      { current: { generation: 9, secret: foreign.current.secret }, previous: new Map() },
      siteId,
      generateTotpSecret(),
    )
    await pool.query(
      `UPDATE facility_users SET totp_secret_enc = $3, totp_enrolled_at = now() WHERE site_id = $1 AND user_id = $2`,
      [siteId, lost.userId, sealed],
    )
    const report = await withTenant(pool, siteId, (client) => rekeySite(client, KEYRING_G2, siteId))
    expect(report.unreadable).toBe(1)
    // Unreadable values are counted, never rewritten.
    expect((await stored(lost.userId)).active).toBe(sealed)
    await pool.query(
      `UPDATE facility_users SET totp_secret_enc = NULL, totp_enrolled_at = NULL WHERE site_id = $1 AND user_id = $2`,
      [siteId, lost.userId],
    )
  })
})
