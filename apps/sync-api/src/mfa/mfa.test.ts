/**
 * Facility MFA end to end, through the real HTTP routes and a real PostgreSQL.
 *
 * Every test makes its own people so that one person's counter, lockout or remembered workstation
 * never decides another test's outcome. `totp_last_counter` is cleared by `freshStep` where a test
 * must prove a second success inside the same 30-second step; replay protection itself is tested
 * without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { CONSULTATION_ROLES, hashPassword } from '@kenelafia/api-contract'
import type {
  FacilityLoginResponse,
  FacilityMfaConfirmResponse,
  FacilityMfaSetupResponse,
  FacilityMfaStatusResponse,
  PlatformLoginResponse,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { createPool, databaseUrl, runMigrations } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { ensurePlatformOperator } from '../platform/bootstrap.js'
import { requirePayloadKeyring } from '../config.js'
import { encryptField } from '../crypto/payloadCrypto.js'
import {
  ecosystemLoginRateLimiter,
  ecosystemWriteRateLimiter,
  loginRateLimiter,
} from '../runtime/rateLimit.js'
import { linkMembership } from '../ecosystem/service.js'
import { ECOSYSTEM_SESSION_HEADER } from '../ecosystem/session.js'
import { generateTotpSecret, totpCode } from './totp.js'
import { MAX_TICKET_ATTEMPTS, findOpenChallenge, settleChallenge } from './service.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const PASSWORD = 'MfaTestPass2026!'
const PLATFORM_USER = `platform-mfa-${randomUUID().slice(0, 6)}`
const PLATFORM_PASS = 'test-platform-pass-min16'
const NEXT_STEP_MS = 30_000

interface Problem {
  code: string
  mfaTicket?: string
  totpSecret?: string
  otpauthUrl?: string
}

describe('facility MFA (PostgreSQL integration)', () => {
  let pool: pg.Pool
  let app: ReturnType<typeof createApp>
  const siteId = `mfa-${randomUUID().slice(0, 8)}`
  const otherSiteId = `mfa-other-${randomUUID().slice(0, 8)}`

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    process.env.SYNC_ENROLL_SECRET ??= 'test-enroll-secret-32-characters-long'
    process.env.SYNC_PAYLOAD_SECRET ??= 'test-payload-secret-min32-characters!!'
    process.env.PLATFORM_OPERATOR_USERNAME = PLATFORM_USER
    process.env.PLATFORM_OPERATOR_PASSWORD = PLATFORM_PASS
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    await ensurePlatformOperator(pool)
    for (const [id, name] of [
      [siteId, 'MFA Test'],
      [otherSiteId, 'MFA Other'],
    ] as const) {
      await pool.query(
        `INSERT INTO sites (id, name, code_prefix, status, security_settings)
         VALUES ($1, $2, 'MFA', 'active', '{"recoveryKeyEnabled":true,"mfaNewDeviceEnabled":false}')`,
        [id, name],
      )
    }
    app = createApp(pool)
  })

  beforeEach(async () => {
    loginRateLimiter.reset()
    ecosystemLoginRateLimiter.reset()
    ecosystemWriteRateLimiter.reset()
    await setSiteMfa(false)
  })

  afterAll(async () => {
    if (!pool) return
    for (const id of [siteId, otherSiteId]) {
      await pool.query('DELETE FROM login_attempts WHERE site_id = $1', [id])
      await pool.query('DELETE FROM mfa_challenges WHERE site_id = $1', [id])
      await pool.query('DELETE FROM device_mfa_trust WHERE site_id = $1', [id])
      await pool.query('DELETE FROM person_memberships WHERE site_id = $1', [id])
      await pool.query('DELETE FROM access_audit_digest WHERE site_id = $1', [id]).catch(() => undefined)
      await pool.query('DELETE FROM access_audit WHERE site_id = $1', [id]).catch(() => undefined)
      await pool.query('DELETE FROM devices WHERE site_id = $1', [id])
      await pool.query('DELETE FROM facility_users WHERE site_id = $1', [id])
      await pool.query('DELETE FROM platform_audit_log WHERE site_id = $1', [id])
      await pool.query('DELETE FROM sites WHERE id = $1', [id]).catch(() => undefined)
    }
    await pool.end()
  })

  // ── fixtures ────────────────────────────────────────────────────────────────────────────────

  async function setSiteMfa(enabled: boolean): Promise<void> {
    await pool.query(
      `UPDATE sites SET security_settings = jsonb_set(security_settings, '{mfaNewDeviceEnabled}', $2::jsonb) - 'mfaMandatory'
        WHERE id = $1`,
      [siteId, JSON.stringify(enabled)],
    )
  }

  async function newUser(
    role = 'Physician',
    site = siteId,
  ): Promise<{ userId: string; username: string }> {
    const userId = randomUUID()
    const username = `mfa-${randomUUID().slice(0, 10)}`
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [site, userId, username, `Person ${username}`, role, JSON.stringify(await hashPassword(PASSWORD))],
    )
    return { userId, username }
  }

  /** Enrol a person directly in the database, as if they had confirmed an authenticator earlier. */
  async function enrolDirectly(userId: string): Promise<string> {
    const secret = generateTotpSecret()
    await pool.query(
      `UPDATE facility_users SET totp_secret_enc = $3, totp_enrolled_at = now(), totp_last_counter = NULL
        WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId, encryptField(requirePayloadKeyring(), siteId, secret)],
    )
    return secret
  }

  /** Test setup only: forget the last accepted step so the current code can prove a second thing. */
  async function freshStep(userId: string): Promise<void> {
    await pool.query(
      `UPDATE facility_users SET totp_last_counter = NULL WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    )
  }

  async function login(
    username: string,
    deviceId: string,
    extra: { mfaTrustToken?: string; password?: string; site?: string } = {},
  ): Promise<Response> {
    return app.request('/api/v1/facility/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteId: extra.site ?? siteId,
        username,
        password: extra.password ?? PASSWORD,
        deviceId,
        deviceLabel: 'MFA test workstation',
        ...(extra.mfaTrustToken ? { mfaTrustToken: extra.mfaTrustToken } : {}),
      }),
    })
  }

  async function complete(ticket: string, code: string): Promise<Response> {
    return app.request('/api/v1/facility/mfa/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket, code }),
    })
  }

  async function signedIn(username: string, deviceId = randomUUID()): Promise<FacilityLoginResponse> {
    const res = await login(username, deviceId)
    expect(res.status).toBe(200)
    return (await res.json()) as FacilityLoginResponse
  }

  async function call(
    session: FacilityLoginResponse,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    return app.request(`/api/v1/facility${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.deviceToken}`,
        'X-Person-Session': session.personSession,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  async function challengeOf(res: Response, expected: string): Promise<Problem> {
    expect(res.status).toBe(expected === 'auth.mfa_locked' ? 429 : 401)
    const body = (await res.json()) as Problem
    expect(body.code).toBe(expected)
    return body
  }

  async function codeOf(res: Response): Promise<string> {
    return ((await res.json()) as Problem).code
  }

  async function trustRows(userId: string): Promise<number> {
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM device_mfa_trust WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    )
    return Number(rows[0].n)
  }

  async function auditActions(userId: string): Promise<string[]> {
    const { rows } = await pool.query<{ action: string }>(
      `SELECT action FROM access_audit WHERE site_id = $1 AND target_id = $2 ORDER BY received_at, at`,
      [siteId, userId],
    )
    return rows.map((r) => r.action)
  }

  async function mfaRow(userId: string): Promise<{
    mfa_mode: string
    enrolled: boolean
    has_secret: boolean
    has_pending: boolean
  }> {
    const { rows } = await pool.query<{
      mfa_mode: string
      enrolled: boolean
      has_secret: boolean
      has_pending: boolean
    }>(
      `SELECT mfa_mode, totp_enrolled_at IS NOT NULL AS enrolled, totp_secret_enc IS NOT NULL AS has_secret,
              totp_pending_secret_enc IS NOT NULL AS has_pending
         FROM facility_users WHERE site_id = $1 AND user_id = $2`,
      [siteId, userId],
    )
    return rows[0]
  }

  // ── sign-in challenge ───────────────────────────────────────────────────────────────────────

  it('does not challenge a person nobody requires and who never enrolled', async () => {
    const person = await newUser()
    const res = await login(person.username, randomUUID())
    expect(res.status).toBe(200)
    expect(((await res.json()) as FacilityLoginResponse).mfaTrustToken).toBeUndefined()
  })

  it('enrols at the first challenged sign-in, then remembers the workstation by its secret only', async () => {
    await setSiteMfa(true)
    const person = await newUser()
    const workstation = randomUUID()

    const enroll = await challengeOf(
      await login(person.username, workstation),
      'auth.mfa_enrollment_required',
    )
    expect(enroll.mfaTicket).toBeTruthy()
    expect(enroll.totpSecret).toMatch(/^[A-Z2-7]+$/)
    expect(enroll.otpauthUrl).toContain(encodeURIComponent(person.username))
    // The candidate is not the person's secret until a code from it is shown.
    expect(await mfaRow(person.userId)).toMatchObject({ enrolled: false, has_secret: false })

    expect(await codeOf(await complete(enroll.mfaTicket!, '000000'))).toBe('auth.mfa_invalid')
    const done = await complete(enroll.mfaTicket!, totpCode(enroll.totpSecret!))
    expect(done.status).toBe(200)
    const session = (await done.json()) as FacilityLoginResponse
    expect(session.deviceToken).toBeTruthy()
    expect(session.mfaTrustToken).toBeTruthy()
    // Enrolment is the person's state, not the administrator's setting.
    expect(await mfaRow(person.userId)).toMatchObject({ mfa_mode: 'inherit', enrolled: true })
    expect(await auditActions(person.userId)).toContain('mfa.enroll')

    // The same workstation presenting its secret is not challenged.
    const remembered = await login(person.username, workstation, {
      mfaTrustToken: session.mfaTrustToken,
    })
    expect(remembered.status).toBe(200)

    // The same device id WITHOUT the secret is challenged: a device id is not a proof.
    await challengeOf(await login(person.username, workstation), 'auth.mfa_required')
    // A forged secret on that device id is challenged too.
    await challengeOf(
      await login(person.username, workstation, { mfaTrustToken: 'forged-not-the-secret' }),
      'auth.mfa_required',
    )
    // The real secret replayed from ANOTHER workstation is challenged.
    await challengeOf(
      await login(person.username, randomUUID(), { mfaTrustToken: session.mfaTrustToken }),
      'auth.mfa_required',
    )
  })

  it('keeps one remembered workstation per person on a shared workstation', async () => {
    await setSiteMfa(true)
    const first = await newUser()
    const second = await newUser()
    const shared = randomUUID()
    const tokens: Record<string, string> = {}
    for (const person of [first, second]) {
      const secret = await enrolDirectly(person.userId)
      const challenge = await challengeOf(await login(person.username, shared), 'auth.mfa_required')
      const done = await complete(challenge.mfaTicket!, totpCode(secret))
      expect(done.status).toBe(200)
      tokens[person.userId] = ((await done.json()) as FacilityLoginResponse).mfaTrustToken!
    }
    // The second person's sign-in did not overwrite the first person's trust.
    for (const person of [first, second]) {
      const res = await login(person.username, shared, { mfaTrustToken: tokens[person.userId] })
      expect(res.status).toBe(200)
    }
    // One person's secret does not open the other person's sign-in.
    await challengeOf(
      await login(first.username, shared, { mfaTrustToken: tokens[second.userId] }),
      'auth.mfa_required',
    )
  })

  it('challenges a person who enrolled themselves even when nobody requires it', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const challenge = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    expect((await complete(challenge.mfaTicket!, totpCode(secret))).status).toBe(200)
    expect((await mfaRow(person.userId)).mfa_mode).toBe('inherit')
  })

  it('refuses a replayed code, even on a fresh ticket', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const code = totpCode(secret)
    const first = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    expect((await complete(first.mfaTicket!, code)).status).toBe(200)
    const second = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    expect(await codeOf(await complete(second.mfaTicket!, code))).toBe('auth.mfa_invalid')
    // The next step's code still works: the refusal was the replay, not the person.
    expect((await complete(second.mfaTicket!, totpCode(secret, Date.now() + NEXT_STEP_MS))).status).toBe(
      200,
    )
  })

  it('deletes a ticket after its last wrong code', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const challenge = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    for (let attempt = 1; attempt < MAX_TICKET_ATTEMPTS; attempt++) {
      expect(await codeOf(await complete(challenge.mfaTicket!, '000000'))).toBe('auth.mfa_invalid')
    }
    expect(await codeOf(await complete(challenge.mfaTicket!, '000000'))).toBe(
      'auth.mfa_attempts_exhausted',
    )
    // Gone: not even the right code redeems it now.
    expect(await codeOf(await complete(challenge.mfaTicket!, totpCode(secret)))).toBe(
      'auth.mfa_ticket_invalid',
    )
  })

  it('locks the person across tickets, and a correct password does not clear it', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    // Five wrong codes on one ticket (the ticket's whole budget)...
    const first = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    for (let attempt = 0; attempt < MAX_TICKET_ATTEMPTS; attempt++) {
      await complete(first.mfaTicket!, '000000')
    }
    // ...then a fresh ticket from the password: one more wrong code locks the person.
    const second = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    expect(await codeOf(await complete(second.mfaTicket!, '000000'))).toBe('auth.mfa_invalid')
    // Locked: the right code is refused, the ticket is gone, and no new ticket is handed out.
    await challengeOf(await complete(second.mfaTicket!, totpCode(secret)), 'auth.mfa_locked')
    await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_locked')
    // An administrator's reset clears the lock with the factor.
    await pool.query(`DELETE FROM login_attempts WHERE scope = 'facility-mfa' AND site_id = $1`, [
      siteId,
    ])
  })

  it('clears the password lockout only once the second factor stands', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const workstation = randomUUID()
    expect((await login(person.username, workstation, { password: 'wrong-password-1' })).status).toBe(
      401,
    )
    const passwordRow = () =>
      pool.query<{ failed: number }>(
        `SELECT failed FROM login_attempts WHERE scope = 'facility' AND site_id = $1 AND username = $2`,
        [siteId, person.username],
      )
    const challenge = await challengeOf(await login(person.username, workstation), 'auth.mfa_required')
    // Right password, second factor owed: the failure count is still there.
    expect((await passwordRow()).rows[0]?.failed).toBe(1)
    expect((await complete(challenge.mfaTicket!, totpCode(secret))).status).toBe(200)
    expect((await passwordRow()).rows).toHaveLength(0)
  })

  it('refuses an expired ticket', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const challenge = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    await pool.query(
      `UPDATE mfa_challenges SET expires_at = now() - interval '1 second' WHERE site_id = $1 AND user_id = $2`,
      [siteId, person.userId],
    )
    expect(await codeOf(await complete(challenge.mfaTicket!, totpCode(secret)))).toBe(
      'auth.mfa_ticket_invalid',
    )
  })

  it('lets exactly one of two concurrent completions of one ticket through', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const challenge = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    const code = totpCode(secret)
    const results = await Promise.all([
      complete(challenge.mfaTicket!, code),
      complete(challenge.mfaTicket!, code),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 401])
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM devices WHERE site_id = $1 AND user_id = $2`,
      [siteId, person.userId],
    )
    expect(rows[0].n).toBe('1')
  })

  it('lets one code through once when two tickets race on it', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const a = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    const b = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    const code = totpCode(secret)
    const results = await Promise.all([complete(a.mfaTicket!, code), complete(b.mfaTicket!, code)])
    expect(results.map((r) => r.status).sort()).toEqual([200, 401])
  })

  it('settles a matched code atomically: one ticket once, one step once', async () => {
    const person = await newUser()
    await enrolDirectly(person.userId)
    const tickets: string[] = []
    for (let i = 0; i < 2; i++) {
      tickets.push(
        (await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')).mfaTicket!,
      )
    }
    const [a, b] = await Promise.all(tickets.map((t) => findOpenChallenge(pool, t)))
    const step = Math.floor(Date.now() / NEXT_STEP_MS)
    // Both challenges were read BEFORE either settled — the interleaving a race produces.
    expect((await settleChallenge(pool, a!, step)).ok).toBe(true)
    // The other ticket carrying the same step is a replay, whatever its own read saw.
    expect(await settleChallenge(pool, b!, step)).toEqual({ ok: false, code: 'auth.mfa_invalid' })
    // The settled ticket is gone, even for a later step.
    expect(await settleChallenge(pool, a!, step + 1)).toEqual({
      ok: false,
      code: 'auth.mfa_ticket_invalid',
    })
  })

  it('refuses the completion when the facility was suspended meanwhile', async () => {
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const challenge = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    await pool.query(`UPDATE sites SET status = 'suspended' WHERE id = $1`, [siteId])
    try {
      const res = await complete(challenge.mfaTicket!, totpCode(secret))
      expect(res.status).toBe(403)
      expect(await codeOf(res)).toBe('site.suspended')
    } finally {
      await pool.query(`UPDATE sites SET status = 'active' WHERE id = $1`, [siteId])
    }
    // The ticket did not survive the refusal.
    expect(await codeOf(await complete(challenge.mfaTicket!, totpCode(secret)))).toBe(
      'auth.mfa_ticket_invalid',
    )
  })

  it('refuses to re-bind a workstation that belongs to another facility', async () => {
    const elsewhere = await newUser('Physician', otherSiteId)
    const theirs = randomUUID()
    expect((await login(elsewhere.username, theirs, { site: otherSiteId })).status).toBe(200)
    const person = await newUser()
    const res = await login(person.username, theirs)
    expect(res.status).toBe(409)
    expect(await codeOf(res)).toBe('enroll.device_conflict')
    const { rows } = await pool.query<{ site_id: string; user_id: string }>(
      'SELECT site_id, user_id FROM devices WHERE id = $1',
      [theirs],
    )
    expect(rows[0]).toEqual({ site_id: otherSiteId, user_id: elsewhere.userId })
  })

  // ── the person's own authenticator ──────────────────────────────────────────────────────────

  it('keeps a self-service secret pending until a code from it is confirmed', async () => {
    const person = await newUser()
    const workstation = randomUUID()
    const session = await signedIn(person.username, workstation)
    const status = (await (await call(session, 'GET', '/mfa')).json()) as FacilityMfaStatusResponse
    expect(status).toMatchObject({ enrolled: false, requiredBy: null, mfaMode: 'inherit' })

    const setup = await call(session, 'POST', '/mfa/setup', {})
    expect(setup.status).toBe(200)
    const candidate = (await setup.json()) as FacilityMfaSetupResponse
    expect(candidate.otpauthUrl.startsWith('otpauth://totp/')).toBe(true)
    expect(await mfaRow(person.userId)).toMatchObject({
      enrolled: false,
      has_secret: false,
      has_pending: true,
    })
    // Still not challenged: a candidate is not an authenticator.
    expect((await login(person.username, randomUUID())).status).toBe(200)

    expect(await codeOf(await call(session, 'POST', '/mfa/confirm', { code: '000000' }))).toBe(
      'auth.mfa_invalid',
    )
    const confirmed = await call(session, 'POST', '/mfa/confirm', {
      code: totpCode(candidate.totpSecret),
    })
    expect(confirmed.status).toBe(200)
    const { mfaTrustToken } = (await confirmed.json()) as FacilityMfaConfirmResponse
    expect(await mfaRow(person.userId)).toMatchObject({
      mfa_mode: 'inherit',
      enrolled: true,
      has_pending: false,
    })
    expect(await auditActions(person.userId)).toContain('mfa.enroll')
    // A confirmation without a pending candidate has nothing to promote.
    await freshStep(person.userId)
    expect(
      await codeOf(
        await call(session, 'POST', '/mfa/confirm', { code: totpCode(candidate.totpSecret) }),
      ),
    ).toBe('mfa.setup_expired')
    // Opted in: a new workstation is challenged; this one, holding its secret, is not.
    await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    expect((await login(person.username, workstation, { mfaTrustToken })).status).toBe(200)
  })

  it('refuses a candidate confirmed after its window', async () => {
    const person = await newUser()
    const session = await signedIn(person.username)
    const candidate = (await (
      await call(session, 'POST', '/mfa/setup', {})
    ).json()) as FacilityMfaSetupResponse
    await pool.query(
      `UPDATE facility_users SET totp_pending_at = now() - interval '1 hour' WHERE site_id = $1 AND user_id = $2`,
      [siteId, person.userId],
    )
    expect(
      await codeOf(
        await call(session, 'POST', '/mfa/confirm', { code: totpCode(candidate.totpSecret) }),
      ),
    ).toBe('mfa.setup_expired')
  })

  it('rotates an enrolled authenticator only with a code from the current one', async () => {
    const person = await newUser()
    const session = await signedIn(person.username)
    const current = await enrolDirectly(person.userId)
    await pool.query(
      `INSERT INTO device_mfa_trust (site_id, device_id, user_id, token_hash)
       SELECT site_id, id, user_id, 'stale' FROM devices WHERE site_id = $1 AND user_id = $2`,
      [siteId, person.userId],
    )
    expect(await codeOf(await call(session, 'POST', '/mfa/setup', {}))).toBe('auth.mfa_invalid')
    expect(await codeOf(await call(session, 'POST', '/mfa/setup', { currentCode: '000000' }))).toBe(
      'auth.mfa_invalid',
    )
    const rotate = await call(session, 'POST', '/mfa/setup', { currentCode: totpCode(current) })
    expect(rotate.status).toBe(200)
    const candidate = (await rotate.json()) as FacilityMfaSetupResponse
    // Until confirmed, the CURRENT authenticator is still the one a sign-in asks for.
    const challenge = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    expect(
      (await complete(challenge.mfaTicket!, totpCode(current, Date.now() + NEXT_STEP_MS))).status,
    ).toBe(200)

    expect(
      (await call(session, 'POST', '/mfa/confirm', { code: totpCode(candidate.totpSecret) })).status,
    ).toBe(200)
    expect(await auditActions(person.userId)).toContain('mfa.rotate')
    // Every workstation remembered under the old authenticator is forgotten but this one.
    expect(await trustRows(person.userId)).toBe(1)
    const next = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    await freshStep(person.userId)
    expect(await codeOf(await complete(next.mfaTicket!, totpCode(current)))).toBe('auth.mfa_invalid')
  })

  it('lets a person turn their own authenticator off only with a code, and only when not required', async () => {
    const person = await newUser()
    const session = await signedIn(person.username)
    expect(await codeOf(await call(session, 'POST', '/mfa/disable', { code: '123456' }))).toBe(
      'mfa.not_enrolled',
    )
    const secret = await enrolDirectly(person.userId)
    await rememberHere(session, person.userId)

    await setSiteMfa(true)
    expect(await codeOf(await call(session, 'POST', '/mfa/disable', { code: totpCode(secret) }))).toBe(
      'security.mfa_site_required',
    )
    await setSiteMfa(false)
    await pool.query(
      `UPDATE facility_users SET mfa_mode = 'required' WHERE site_id = $1 AND user_id = $2`,
      [siteId, person.userId],
    )
    expect(await codeOf(await call(session, 'POST', '/mfa/disable', { code: totpCode(secret) }))).toBe(
      'security.mfa_admin_required',
    )
    await pool.query(
      `UPDATE facility_users SET mfa_mode = 'inherit' WHERE site_id = $1 AND user_id = $2`,
      [siteId, person.userId],
    )
    expect(await codeOf(await call(session, 'POST', '/mfa/disable', { code: '000000' }))).toBe(
      'auth.mfa_invalid',
    )
    expect(await mfaRow(person.userId)).toMatchObject({ enrolled: true })

    const off = await call(session, 'POST', '/mfa/disable', { code: totpCode(secret) })
    expect(off.status).toBe(200)
    expect(await mfaRow(person.userId)).toMatchObject({
      mfa_mode: 'inherit',
      enrolled: false,
      has_secret: false,
    })
    expect(await trustRows(person.userId)).toBe(0)
    expect(await auditActions(person.userId)).toContain('mfa.disable')
    expect((await login(person.username, randomUUID())).status).toBe(200)
    // No route strips the factor without a code.
    expect((await call(session, 'DELETE', '/mfa')).status).toBe(404)
  })

  async function rememberHere(session: FacilityLoginResponse, userId: string): Promise<void> {
    await pool.query(
      `INSERT INTO device_mfa_trust (site_id, device_id, user_id, token_hash)
       SELECT site_id, id, user_id, 'remembered' FROM devices
        WHERE site_id = $1 AND user_id = $2 AND token_hash IS NOT NULL
       ON CONFLICT DO NOTHING`,
      [siteId, userId],
    )
    expect(session.deviceToken).toBeTruthy()
  }

  // ── administration ──────────────────────────────────────────────────────────────────────────

  it('lets an administrator set a requirement without touching the secret, and journals it', async () => {
    const admin = await newUser('ItAdmin')
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const adminSession = await signedIn(admin.username)

    const listed = await call(adminSession, 'GET', '/mfa/users')
    expect(listed.status).toBe(200)
    const users = (
      (await listed.json()) as {
        users: {
          userId: string
          totpEnrolled: boolean
          passkeyEnrolled: boolean
          lastSuccessfulLoginAt: string | null
        }[]
      }
    ).users
    const summary = users.find((u) => u.userId === person.userId)
    expect(summary?.totpEnrolled).toBe(true)
    expect(summary?.passkeyEnrolled).toBe(false)
    // Never signed in yet: the roster must say so, so an idle cut-off is operable.
    expect(summary?.lastSuccessfulLoginAt).toBeNull()

    for (const mode of ['required', 'off'] as const) {
      const res = await call(adminSession, 'PATCH', `/mfa/users/${person.userId}`, { mfaMode: mode })
      expect(res.status).toBe(200)
    }
    // `off` exempts from the requirement; the factor the person set up is still theirs.
    expect(await mfaRow(person.userId)).toMatchObject({
      mfa_mode: 'off',
      enrolled: true,
      has_secret: true,
    })
    const challenge = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    expect((await complete(challenge.mfaTicket!, totpCode(secret))).status).toBe(200)
    expect(await auditActions(person.userId)).toEqual(
      expect.arrayContaining(['mfa.mode-required', 'mfa.mode-off']),
    )

    const missing = await call(adminSession, 'PATCH', `/mfa/users/${randomUUID()}`, { mfaMode: 'off' })
    expect(missing.status).toBe(404)
    expect(await codeOf(missing)).toBe('user.not_found')

    const caregiver = await signedIn((await newUser()).username)
    expect(
      (await call(caregiver, 'PATCH', `/mfa/users/${person.userId}`, { mfaMode: 'off' })).status,
    ).toBe(403)
    expect((await call(caregiver, 'GET', '/mfa/users')).status).toBe(403)
  })

  it("lets an administrator reset someone's authenticator, forgetting every workstation", async () => {
    await setSiteMfa(true)
    const admin = await newUser('ItAdmin')
    const person = await newUser()
    const adminSecret = await enrolDirectly(admin.userId)
    const adminChallenge = await challengeOf(
      await login(admin.username, randomUUID()),
      'auth.mfa_required',
    )
    const adminDone = await complete(adminChallenge.mfaTicket!, totpCode(adminSecret))
    expect(adminDone.status).toBe(200)
    const adminSession = (await adminDone.json()) as FacilityLoginResponse

    const secret = await enrolDirectly(person.userId)
    const workstation = randomUUID()
    const challenge = await challengeOf(await login(person.username, workstation), 'auth.mfa_required')
    const done = (await (
      await complete(challenge.mfaTicket!, totpCode(secret))
    ).json()) as FacilityLoginResponse
    expect(await trustRows(person.userId)).toBe(1)
    // An open ticket is dropped by the reset too.
    const open = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')

    const reset = await call(adminSession, 'POST', `/mfa/users/${person.userId}/reset`)
    expect(reset.status).toBe(200)
    expect(await mfaRow(person.userId)).toMatchObject({ enrolled: false, has_secret: false })
    expect(await trustRows(person.userId)).toBe(0)
    expect(await auditActions(person.userId)).toContain('mfa.reset')
    expect(
      await codeOf(await complete(open.mfaTicket!, totpCode(secret, Date.now() + NEXT_STEP_MS))),
    ).toBe('auth.mfa_ticket_invalid')
    // The remembered workstation is challenged again, and the person re-enrols there.
    await challengeOf(
      await login(person.username, workstation, { mfaTrustToken: done.mfaTrustToken }),
      'auth.mfa_enrollment_required',
    )

    // Not on oneself, not on nobody.
    expect((await call(adminSession, 'POST', `/mfa/users/${admin.userId}/reset`)).status).toBe(403)
    expect((await call(adminSession, 'POST', `/mfa/users/${randomUUID()}/reset`)).status).toBe(404)
  })

  it('forgets a workstation when an administrator revokes it', async () => {
    const admin = await newUser('ItAdmin')
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const workstation = randomUUID()
    const challenge = await challengeOf(await login(person.username, workstation), 'auth.mfa_required')
    const done = (await (
      await complete(challenge.mfaTicket!, totpCode(secret))
    ).json()) as FacilityLoginResponse
    expect(await trustRows(person.userId)).toBe(1)

    const adminSession = await signedIn(admin.username)
    expect((await call(adminSession, 'DELETE', `/devices/${workstation}`)).status).toBe(200)
    expect(await trustRows(person.userId)).toBe(0)
    await challengeOf(
      await login(person.username, workstation, { mfaTrustToken: done.mfaTrustToken }),
      'auth.mfa_required',
    )
  })

  // ── the account door ─────────────────────────────────────────────────────────────

  it('challenges the account entering an establishment, and finishes on the same completion', async () => {
    await setSiteMfa(true)
    const member = await newUser()
    const secret = await enrolDirectly(member.userId)
    const accountLogin = `mfa-acct-${randomUUID().slice(0, 8)}`
    const registered = await app.request('/api/v1/ecosystem/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: accountLogin, password: PASSWORD, displayName: 'Dr Account' }),
    })
    expect(registered.status).toBe(201)
    const accountSession = ((await registered.json()) as { session: string }).session
    const named = { login: accountLogin, facilityUserId: member.userId }
    const desk = { userId: member.userId, deviceId: randomUUID() }
    expect((await linkMembership(pool, siteId, named, desk)).ok).toBe(true)
    const confirmed = await app.request(`/api/v1/ecosystem/memberships/${siteId}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [ECOSYSTEM_SESSION_HEADER]: accountSession },
      body: JSON.stringify({ password: PASSWORD }),
    })
    expect(confirmed.status).toBe(200)

    const workstation = randomUUID()
    const enter = (extra: Record<string, unknown> = {}) =>
      app.request('/api/v1/ecosystem/enter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [ECOSYSTEM_SESSION_HEADER]: accountSession },
        body: JSON.stringify({
          siteId,
          password: PASSWORD,
          deviceId: workstation,
          deviceLabel: 'Account workstation',
          ...extra,
        }),
      })

    expect((await enter({ deviceLabel: 'x'.repeat(500) })).status).toBe(400)
    const challenge = await challengeOf(await enter(), 'auth.mfa_required')
    // No session for this workstation until the code is in.
    const before = await pool.query('SELECT 1 FROM devices WHERE id = $1', [workstation])
    expect(before.rows).toHaveLength(0)

    const done = await complete(challenge.mfaTicket!, totpCode(secret))
    expect(done.status).toBe(200)
    const session = (await done.json()) as FacilityLoginResponse
    expect(session.user.userId).toBe(member.userId)
    expect(session.mfaTrustToken).toBeTruthy()
    const entered = await pool.query<{ action: string }>(
      `SELECT action FROM access_audit WHERE site_id = $1 AND device_id = $2`,
      [siteId, workstation],
    )
    expect(entered.rows.map((r) => r.action)).toContain('ecosystem.enter')

    // The remembered workstation enters without a code next time.
    expect((await enter({ mfaTrustToken: session.mfaTrustToken })).status).toBe(200)
  })

  // ── the platform operator ───────────────────────────────────────────────────────────────────

  it("lets the platform operator reset an administrator's authenticator, and nobody else's", async () => {
    const platformLogin = await app.request('/api/v1/platform/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: PLATFORM_USER, password: PLATFORM_PASS }),
    })
    expect(platformLogin.status).toBe(200)
    const token = ((await platformLogin.json()) as PlatformLoginResponse).token
    const reset = (username: string, site = siteId) =>
      app.request(`/api/v1/platform/sites/${site}/mfa-reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ username }),
      })

    const admin = await newUser('ItAdmin')
    const caregiver = await newUser()
    await enrolDirectly(admin.userId)
    await enrolDirectly(caregiver.userId)

    const refused = await reset(caregiver.username)
    expect(refused.status).toBe(403)
    expect(await codeOf(refused)).toBe('mfa.reset_not_administrator')
    expect((await mfaRow(caregiver.userId)).enrolled).toBe(true)
    expect(await codeOf(await reset('nobody-here'))).toBe('user.not_found')
    expect(await codeOf(await reset(admin.username, 'no-such-site'))).toBe('site.not_found')

    expect((await reset(admin.username.toUpperCase())).status).toBe(200)
    expect(await mfaRow(admin.userId)).toMatchObject({ enrolled: false, has_secret: false })
    expect(await auditActions(admin.userId)).toContain('mfa.reset-by-platform')
    const journal = await pool.query<{ action: string }>(
      `SELECT action FROM platform_audit_log WHERE site_id = $1 AND action = 'site.mfa-reset'`,
      [siteId],
    )
    expect(journal.rows.length).toBeGreaterThan(0)
    expect(
      (
        await app.request(`/api/v1/platform/sites/${siteId}/mfa-reset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: admin.username }),
        })
      ).status,
    ).toBe(401)
  })

  // ── facility-wide mandate ────────────────────────────────────────────────────────

  async function setSiteMandate(security: Record<string, unknown>): Promise<void> {
    await pool.query(`UPDATE sites SET security_settings = $2::jsonb WHERE id = $1`, [
      siteId,
      JSON.stringify({ recoveryKeyEnabled: true, mfaNewDeviceEnabled: false, ...security }),
    ])
  }

  it('the mandate challenges EVERY role, even a person exempted with `off` before it was switched on', async () => {
    for (const role of CONSULTATION_ROLES) {
      const person = await newUser(role)
      await pool.query(
        `UPDATE facility_users SET mfa_mode = 'off' WHERE site_id = $1 AND user_id = $2`,
        [siteId, person.userId],
      )
      // Control: without the mandate, `off` really does exempt.
      await setSiteMandate({ mfaNewDeviceEnabled: true })
      expect((await login(person.username, randomUUID())).status).toBe(200)
      // With it, the exemption no longer stands and the person must enrol.
      await setSiteMandate({ mfaNewDeviceEnabled: true, mfaMandatory: true })
      const challenge = await challengeOf(
        await login(person.username, randomUUID()),
        'auth.mfa_enrollment_required',
      )
      expect(challenge.mfaTicket).toBeTruthy()
    }
  })

  it('a mandate alone implies the facility check, and a missing field reads as no mandate', async () => {
    const person = await newUser()
    await setSiteMandate({ mfaNewDeviceEnabled: false, mfaMandatory: true })
    await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_enrollment_required')
    // A row written before the field existed: no mandate, no challenge.
    await setSiteMandate({ mfaNewDeviceEnabled: false })
    expect((await login(person.username, randomUUID())).status).toBe(200)
  })

  it('an unreadable mandate refuses every sign-in instead of reading as "no mandate"', async () => {
    const person = await newUser()
    await setSiteMandate({ mfaMandatory: 'yes' })
    const res = await login(person.username, randomUUID())
    expect(res.status).not.toBe(200)
    expect(await codeOf(res)).toBe('site.security_corrupt')
  })

  it('while the mandate stands: no exemption, no self-disable, no way to switch the check off', async () => {
    const admin = await newUser('ItAdmin')
    const person = await newUser()
    const secret = await enrolDirectly(person.userId)
    const adminSession = await signedIn(admin.username)

    const on = await call(adminSession, 'PATCH', '/security', { mfaMandatory: true })
    expect(on.status).toBe(200)
    expect(((await on.json()) as { security: Record<string, boolean> }).security).toMatchObject({
      mfaMandatory: true,
      mfaNewDeviceEnabled: true,
    })

    // An administrator cannot exempt anyone.
    const exempt = await call(adminSession, 'PATCH', `/mfa/users/${person.userId}`, { mfaMode: 'off' })
    expect(exempt.status).toBe(403)
    expect(await codeOf(exempt)).toBe('security.mfa_site_required')
    expect((await mfaRow(person.userId)).mfa_mode).toBe('inherit')

    // The list says so, and a person's own status names the facility as the requirer.
    const listed = (await (await call(adminSession, 'GET', '/mfa/users')).json()) as {
      siteMandatory: boolean
    }
    expect(listed.siteMandatory).toBe(true)

    // Even a person whose stored mode is `off` is told the facility requires it, and cannot turn it off.
    await pool.query(`UPDATE facility_users SET mfa_mode = 'off' WHERE site_id = $1 AND user_id = $2`, [
      siteId,
      person.userId,
    ])
    const challenge = await challengeOf(await login(person.username, randomUUID()), 'auth.mfa_required')
    const done = await complete(challenge.mfaTicket!, totpCode(secret))
    expect(done.status).toBe(200)
    const personSession = (await done.json()) as FacilityLoginResponse
    const status = (await (await call(personSession, 'GET', '/mfa')).json()) as FacilityMfaStatusResponse
    expect(status.requiredBy).toBe('site')
    await freshStep(person.userId)
    const disable = await call(personSession, 'POST', '/mfa/disable', { code: totpCode(secret) })
    expect(await codeOf(disable)).toBe('security.mfa_site_required')

    // The check cannot be switched off underneath the mandate: it has to be lifted first.
    const off = await call(adminSession, 'PATCH', '/security', { mfaNewDeviceEnabled: false })
    expect(((await off.json()) as { security: Record<string, boolean> }).security).toMatchObject({
      mfaMandatory: true,
      mfaNewDeviceEnabled: true,
    })
    const lifted = await call(adminSession, 'PATCH', '/security', {
      mfaMandatory: false,
      mfaNewDeviceEnabled: false,
    })
    expect(((await lifted.json()) as { security: Record<string, boolean> }).security).toMatchObject({
      mfaMandatory: false,
      mfaNewDeviceEnabled: false,
    })
  })
})
