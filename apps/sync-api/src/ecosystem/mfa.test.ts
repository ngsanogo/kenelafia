/**
 * Account-plane MFA: parity with facility guarantees (single-use ticket/code, lockout, journal).
 * Each test owns its account so counters do not leak across cases.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { LOGIN_FREE_ATTEMPTS } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { MAX_TICKET_ATTEMPTS } from '../mfa/service.js'
import { totpCode } from '../mfa/totp.js'
import {
  ecosystemLoginRateLimiter,
  ecosystemReadRateLimiter,
  ecosystemWriteRateLimiter,
} from '../runtime/rateLimit.js'
import { openTestPool } from '../sync/testHelpers.js'
import { findPersonChallenge, settlePersonChallenge } from './mfa.js'
import { ECOSYSTEM_SESSION_HEADER } from './session.js'

const PASSWORD = 'SecurePass2024!'
const WRONG_CODE = '000000'
const NEXT_STEP_MS = 30_000
/** Self-service code checks one client address may make per minute (`ecosystemLoginRateLimiter`). */
const SELF_SERVICE_BUDGET = 20

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

// The account door's limiters count per client address, and every test calls from the same one:
// each test starts with the whole budget, whatever ran before it.
beforeEach(() => {
  ecosystemLoginRateLimiter.reset()
  ecosystemWriteRateLimiter.reset()
  ecosystemReadRateLimiter.reset()
})

async function post(
  path: string,
  body: unknown,
  session?: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return createApp(pool).request(`/api/v1/ecosystem${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(session ? { [ECOSYSTEM_SESSION_HEADER]: session } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

async function get(path: string, session: string): Promise<Response> {
  return createApp(pool).request(`/api/v1/ecosystem${path}`, {
    headers: { [ECOSYSTEM_SESSION_HEADER]: session },
  })
}

async function codeOf(res: Response): Promise<string | undefined> {
  return ((await res.json()) as { code?: string }).code
}

/** `times` requests one after the other. */
async function inTurn(times: number, send: () => Promise<Response>): Promise<Response[]> {
  const responses = []
  for (let n = 0; n < times; n++) responses.push(await send())
  return responses
}

/** A registered account with a login of its own, no authenticator yet. */
async function registeredAccount(): Promise<{ login: string; personId: string; session: string }> {
  const login = `mfa-${randomUUID().slice(0, 8)}`
  const registered = await post('/register', { login, password: PASSWORD, displayName: 'MFA Tester' })
  expect(registered.status).toBe(201)
  const home = (await registered.json()) as { session: string; person: { id: string } }
  return { login, personId: home.person.id, session: home.session }
}

/** A registered account, enrolled through the real setup + confirm; the confirm spent `now`. */
async function enrolledAccount(): Promise<{
  login: string
  personId: string
  session: string
  secret: string
}> {
  const account = await registeredAccount()
  const setup = await post('/mfa/setup', {}, account.session)
  expect(setup.status).toBe(200)
  const { totpSecret } = (await setup.json()) as { totpSecret: string }
  expect((await post('/mfa/confirm', { code: totpCode(totpSecret) }, account.session)).status).toBe(200)
  return { ...account, secret: totpSecret }
}

/** Forget the spent step, so a test can prove a second success inside the same 30 seconds. */
async function freshStep(personId: string): Promise<void> {
  await pool.query(`UPDATE persons SET totp_last_counter = NULL WHERE id = $1`, [personId])
}

/** The second-factor ticket a right password earns an enrolled account. */
async function ticketFor(login: string): Promise<string> {
  const res = await post('/login', { login, password: PASSWORD })
  const body = (await res.json()) as { code: string; mfaTicket?: string }
  expect(body.code).toBe('auth.mfa_required')
  return body.mfaTicket ?? ''
}

async function enrolled(session: string): Promise<boolean> {
  const status = await get('/mfa', session)
  expect(status.status).toBe(200)
  return ((await status.json()) as { enrolled: boolean }).enrolled
}

/** Wrong account passwords the lockout still counts for `login`; null once the count is cleared. */
async function passwordFailures(login: string): Promise<number | null> {
  const { rows } = await pool.query<{ failed: number }>(
    `SELECT failed FROM login_attempts WHERE scope = 'ecosystem' AND site_id = '' AND username = $1`,
    [login],
  )
  return rows[0]?.failed ?? null
}

async function journal(personId: string): Promise<string[]> {
  const { rows } = await pool.query<{ action: string }>(
    `SELECT action FROM platform_audit_log
      WHERE operator_id IS NULL AND site_id IS NULL AND detail->>'personId' = $1
      ORDER BY at, action`,
    [personId],
  )
  return rows.map((r) => r.action)
}

describe('enrolling an authenticator', () => {
  it('setting up hands out a secret, and a code from it enrols the account', async () => {
    const account = await registeredAccount()

    const setup = await post('/mfa/setup', {}, account.session)
    const { totpSecret } = (await setup.json()) as { totpSecret: string }
    const enrolledBeforeConfirm = await enrolled(account.session)
    const confirm = await post('/mfa/confirm', { code: totpCode(totpSecret) }, account.session)

    expect(setup.status).toBe(200)
    expect(totpSecret.length).toBeGreaterThan(10)
    expect(enrolledBeforeConfirm).toBe(false)
    expect(confirm.status).toBe(200)
    expect(await enrolled(account.session)).toBe(true)
  })

  it('confirms one candidate once, even when two confirmations race', async () => {
    const account = await registeredAccount()
    const { totpSecret } = (await (await post('/mfa/setup', {}, account.session)).json()) as {
      totpSecret: string
    }
    const code = totpCode(totpSecret)

    const results = await Promise.all([
      post('/mfa/confirm', { code }, account.session),
      post('/mfa/confirm', { code }, account.session),
    ])

    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
  })

  it('journals enrol, rotate and disable in the platform journal, naming only the account', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)

    const rotation = await post('/mfa/setup', { currentCode: totpCode(account.secret) }, account.session)
    const { totpSecret } = (await rotation.json()) as { totpSecret: string }
    const confirm = await post('/mfa/confirm', { code: totpCode(totpSecret) }, account.session)
    await freshStep(account.personId)
    const disable = await post('/mfa/disable', { code: totpCode(totpSecret) }, account.session)

    expect(confirm.status).toBe(200)
    expect(disable.status).toBe(200)
    expect(await journal(account.personId)).toEqual([
      'account.mfa-enroll',
      'account.mfa-rotate',
      'account.mfa-disable',
    ])
  })
})

describe('signing in with the second factor', () => {
  it("an enrolled account's password alone opens no session: it earns a second-factor ticket", async () => {
    const account = await enrolledAccount()

    const res = await post('/login', { login: account.login, password: PASSWORD })

    expect(res.status).toBe(401)
    const body = (await res.json()) as { code: string; mfaTicket?: string; session?: string }
    expect(body.code).toBe('auth.mfa_required')
    expect(typeof body.mfaTicket).toBe('string')
    expect(body.session).toBeUndefined()
  })

  it('a valid code on the ticket opens a working account session', async () => {
    const account = await enrolledAccount()
    // Confirm spent this 30s step; clear so a second success is possible in-window.
    await freshStep(account.personId)
    const ticket = await ticketFor(account.login)

    const res = await post('/mfa/complete', { ticket, code: totpCode(account.secret) })

    expect(res.status).toBe(200)
    const { session } = (await res.json()) as { session: string }
    expect((await get('/me', session)).status).toBe(200)
  })

  it('a wrong code on the ticket is refused, and opens no session', async () => {
    const account = await enrolledAccount()
    const ticket = await ticketFor(account.login)

    const res = await post('/mfa/complete', { ticket, code: WRONG_CODE })

    expect(res.status).toBe(401)
    const body = (await res.json()) as { code: string; session?: string }
    expect(body.code).toBe('auth.mfa_invalid')
    expect(body.session).toBeUndefined()
  })

  it('clears the account-password lockout only once the second factor stands', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)
    expect((await post('/login', { login: account.login, password: 'wrong-password-1' })).status).toBe(
      401,
    )
    const ticket = await ticketFor(account.login)
    // Password OK but MFA still owed — failure count must remain until complete.
    const owed = await passwordFailures(account.login)

    const completed = await post('/mfa/complete', { ticket, code: totpCode(account.secret) })

    expect(owed).toBe(1)
    expect(completed.status).toBe(200)
    expect(await passwordFailures(account.login)).toBeNull()
  })

  it('lets exactly one of two concurrent completions of one ticket through', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)
    const ticket = await ticketFor(account.login)
    const code = totpCode(account.secret)

    const results = await Promise.all([
      post('/mfa/complete', { ticket, code }),
      post('/mfa/complete', { ticket, code }),
    ])

    expect(results.map((r) => r.status).sort()).toEqual([200, 401])
  })

  it('lets one code through once when two tickets race on it', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)
    const a = await ticketFor(account.login)
    const b = await ticketFor(account.login)
    const code = totpCode(account.secret)

    const results = await Promise.all([
      post('/mfa/complete', { ticket: a, code }),
      post('/mfa/complete', { ticket: b, code }),
    ])

    expect(results.map((r) => r.status).sort()).toEqual([200, 401])
  })

  it('settles a matched code atomically: one ticket once, one step once', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)
    const tickets = [await ticketFor(account.login), await ticketFor(account.login)]
    // Read both before either settles — race interleaving.
    const [a, b] = await Promise.all(tickets.map((t) => findPersonChallenge(pool, t)))
    const step = Math.floor(Date.now() / NEXT_STEP_MS)

    const first = await settlePersonChallenge(pool, a!, step)
    const sameStep = await settlePersonChallenge(pool, b!, step)
    const settledAgain = await settlePersonChallenge(pool, a!, step + 1)

    expect(first).toEqual({ ok: true })
    expect(sameStep).toEqual({ ok: false, code: 'auth.mfa_invalid' })
    expect(settledAgain).toEqual({ ok: false, code: 'auth.mfa_ticket_invalid' })
  })

  it('refuses a replayed code at sign-in, even on a fresh ticket', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)
    const code = totpCode(account.secret)
    expect((await post('/mfa/complete', { ticket: await ticketFor(account.login), code })).status).toBe(
      200,
    )
    const second = await ticketFor(account.login)

    const replay = await post('/mfa/complete', { ticket: second, code })
    const nextStep = await post('/mfa/complete', {
      ticket: second,
      code: totpCode(account.secret, Date.now() + NEXT_STEP_MS),
    })

    expect(await codeOf(replay)).toBe('auth.mfa_invalid')
    // Next step still works — refusal was the replay.
    expect(nextStep.status).toBe(200)
  })

  it('deletes a ticket after its last wrong code', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)
    const ticket = await ticketFor(account.login)

    const spent = await inTurn(MAX_TICKET_ATTEMPTS - 1, () =>
      post('/mfa/complete', { ticket, code: WRONG_CODE }),
    )
    const last = await post('/mfa/complete', { ticket, code: WRONG_CODE })
    const rightCodeAfterwards = await post('/mfa/complete', { ticket, code: totpCode(account.secret) })

    expect(await Promise.all(spent.map(codeOf))).toEqual(
      Array(MAX_TICKET_ATTEMPTS - 1).fill('auth.mfa_invalid'),
    )
    expect(await codeOf(last)).toBe('auth.mfa_attempts_exhausted')
    expect(await codeOf(rightCodeAfterwards)).toBe('auth.mfa_ticket_invalid')
  })
})

describe('turning the authenticator off', () => {
  it('a valid code disables the authenticator, and sign-in is password-only again', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)

    const disable = await post('/mfa/disable', { code: totpCode(account.secret) }, account.session)
    const signIn = await post('/login', { login: account.login, password: PASSWORD })

    expect(disable.status).toBe(200)
    expect(signIn.status).toBe(200)
    expect(typeof ((await signIn.json()) as { session: string }).session).toBe('string')
  })

  it('a wrong code leaves the authenticator on', async () => {
    const account = await enrolledAccount()

    const disable = await post('/mfa/disable', { code: WRONG_CODE }, account.session)

    expect(disable.status).toBe(401)
    expect(await codeOf(disable)).toBe('auth.mfa_invalid')
    expect(await enrolled(account.session)).toBe(true)
  })

  it('spends the code that rotates the authenticator, so it cannot also disable it', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)
    const code = totpCode(account.secret)

    const rotation = await post('/mfa/setup', { currentCode: code }, account.session)
    // Same code must not also disable (stolen-tab replay).
    const replay = await post('/mfa/disable', { code }, account.session)
    const nextStep = await post(
      '/mfa/disable',
      { code: totpCode(account.secret, Date.now() + NEXT_STEP_MS) },
      account.session,
    )

    expect(rotation.status).toBe(200)
    expect(await codeOf(replay)).toBe('auth.mfa_invalid')
    expect(nextStep.status).toBe(200)
  })
})

describe('bounds on the self-service doors', () => {
  it('counts wrong codes at confirmation, rotation and disable against the person, then locks', async () => {
    const account = await enrolledAccount()
    await freshStep(account.personId)
    // Rotation leaves a candidate so confirm can fail a code too.
    expect(
      (await post('/mfa/setup', { currentCode: totpCode(account.secret) }, account.session)).status,
    ).toBe(200)

    // Free failures spread across doors; the next locks.
    const free = [
      await post('/mfa/confirm', { code: WRONG_CODE }, account.session),
      await post('/mfa/disable', { code: WRONG_CODE }, account.session),
      await post('/mfa/setup', {}, account.session),
      await post('/mfa/setup', { currentCode: WRONG_CODE }, account.session),
      await post('/mfa/disable', { code: WRONG_CODE }, account.session),
    ]
    const locking = await post('/mfa/disable', { code: WRONG_CODE }, account.session)
    const rightCode = await post(
      '/mfa/disable',
      { code: totpCode(account.secret, Date.now() + NEXT_STEP_MS) },
      account.session,
    )
    const signIn = await post('/login', { login: account.login, password: PASSWORD })

    expect(await Promise.all(free.map(codeOf))).toEqual(
      Array(LOGIN_FREE_ATTEMPTS).fill('auth.mfa_invalid'),
    )
    expect(await codeOf(locking)).toBe('auth.mfa_invalid')
    expect(await codeOf(rightCode)).toBe('auth.mfa_locked')
    expect(await codeOf(signIn)).toBe('auth.mfa_locked')
  })

  it('validates every body through the contract', async () => {
    const account = await enrolledAccount()

    const tooLong = await post('/mfa/confirm', { code: '1'.repeat(17) }, account.session)
    const oversizedTicket = await post('/mfa/complete', { ticket: 'x'.repeat(129), code: WRONG_CODE })

    expect(tooLong.status).toBe(400)
    expect(((await tooLong.json()) as { errors: unknown[] }).errors).toEqual([
      { field: 'code', code: 'validation.max_length' },
    ])
    expect(oversizedTicket.status).toBe(400)
  })

  it('paces the self-service code checks per client address', async () => {
    const account = await enrolledAccount()
    const oneAddress = { 'X-Forwarded-For': '198.51.100.7' }
    const anotherAddress = { 'X-Forwarded-For': '198.51.100.8' }
    // Malformed after the limiter — no TOTP check, so lockout does not stand in for pacing.
    const malformed = { code: 123 }

    const withinBudget = await inTurn(SELF_SERVICE_BUDGET, () =>
      post('/mfa/disable', malformed, account.session, oneAddress),
    )
    const overBudget = await post('/mfa/disable', malformed, account.session, oneAddress)
    const elsewhere = await post('/mfa/disable', malformed, account.session, anotherAddress)

    expect(withinBudget.map((r) => r.status)).toEqual(Array(SELF_SERVICE_BUDGET).fill(400))
    expect(overBudget.status).toBe(429)
    expect(await codeOf(overBudget)).toBe('rate.limited')
    expect(elsewhere.status).toBe(400)
  })
})
