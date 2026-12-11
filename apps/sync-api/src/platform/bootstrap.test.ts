import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import pg from 'pg'
import { createPool, runMigrations, databaseUrl } from '../db/db.js'
import { ensurePlatformOperator, requirePlatformOperatorCredentials } from './bootstrap.js'
import { requireDatabase } from '../test/support.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

describe('requirePlatformOperatorCredentials', () => {
  const prevUser = process.env.PLATFORM_OPERATOR_USERNAME
  const prevPass = process.env.PLATFORM_OPERATOR_PASSWORD

  afterAll(() => {
    if (prevUser === undefined) delete process.env.PLATFORM_OPERATOR_USERNAME
    else process.env.PLATFORM_OPERATOR_USERNAME = prevUser
    if (prevPass === undefined) delete process.env.PLATFORM_OPERATOR_PASSWORD
    else process.env.PLATFORM_OPERATOR_PASSWORD = prevPass
  })

  it('rejects repeated and digit-only seeds that pass the length floor alone', () => {
    process.env.PLATFORM_OPERATOR_USERNAME = 'platform'
    process.env.PLATFORM_OPERATOR_PASSWORD = 'aaaaaaaaaaaaaaaa'
    expect(() => requirePlatformOperatorCredentials()).toThrow(/rejected/)
    process.env.PLATFORM_OPERATOR_PASSWORD = '1234567890123456'
    expect(() => requirePlatformOperatorCredentials()).toThrow(/rejected/)
    process.env.PLATFORM_OPERATOR_PASSWORD = 'test-platform-pass-min16'
    expect(requirePlatformOperatorCredentials().password).toBe('test-platform-pass-min16')
  })
})

describe('ensurePlatformOperator', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    process.env.SYNC_ENROLL_SECRET = 'test-enroll-secret-32-characters-long'
    process.env.SYNC_PAYLOAD_SECRET = 'test-payload-secret-min32-characters!!'
    process.env.PLATFORM_OPERATOR_USERNAME = 'platform'
    process.env.PLATFORM_OPERATOR_PASSWORD = 'test-platform-pass-min16'
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  it('creates exactly one operator and stays idempotent under concurrent calls', async () => {
    await Promise.all([
      ensurePlatformOperator(pool),
      ensurePlatformOperator(pool),
      ensurePlatformOperator(pool),
    ])

    const count = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM platform_operators WHERE LOWER(username) = 'platform'`,
    )
    expect(Number(count.rows[0]?.count ?? 0)).toBe(1)

    await ensurePlatformOperator(pool)
    const again = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM platform_operators WHERE LOWER(username) = 'platform'`,
    )
    expect(Number(again.rows[0]?.count ?? 0)).toBe(1)
  })

  /**
   * The env value is a BOOTSTRAP SEED, not a permanent source of truth: `ensurePlatformOperator`
   * runs at every startup, so updating the stored hash to match `PLATFORM_OPERATOR_PASSWORD` would
   * silently revert any rotation done through another path on the next container restart.
   */
  it('does NOT overwrite a password that was rotated away from the env seed', async () => {
    const app = await import('../app.js').then((m) => m.createApp(pool))
    const login = (password: string) =>
      app.request('/api/v1/platform/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'platform', password }),
      })

    // The account exists with the seed.
    await ensurePlatformOperator(pool)
    expect((await login('test-platform-pass-min16')).status).toBe(200)

    // Someone rotates it out of band. A restart must not undo that.
    // Seed must still satisfy accountPasswordIssue (letter + digit) even though unused for login.
    process.env.PLATFORM_OPERATOR_PASSWORD = 'test-platform-pass-alt16ch1'
    await ensurePlatformOperator(pool)

    expect((await login('test-platform-pass-alt16ch1')).status).toBe(401)
    expect((await login('test-platform-pass-min16')).status).toBe(200)

    process.env.PLATFORM_OPERATOR_PASSWORD = 'test-platform-pass-min16'
  })

  /**
   * A stored hash nobody can sign in with is not a rotation, and must not be reported as one.
   *
   * An operator seeded under the fast test KDF is refused by the real API's PBKDF2 floor; boot must
   * not then log `platform_operator_password_rotated_out_of_env`, pointing at a rotated password that
   * never existed while every login fails. Below-floor here is `iterations: 1` (this runtime's floor is
   * the fast KDF's), the same refusal.
   */
  it('names an unusable stored hash for what it is, and leaves it untouched', async () => {
    await ensurePlatformOperator(pool)
    const select = `SELECT password_hash FROM platform_operators WHERE LOWER(username) = 'platform'`
    const original = (await pool.query<{ password_hash: unknown }>(select)).rows[0]?.password_hash
    const unusable = { salt: 'AAAAAAAAAAAAAAAAAAAAAA==', hash: 'AAAA', iterations: 1 }
    await pool.query(
      `UPDATE platform_operators SET password_hash = $1 WHERE LOWER(username) = 'platform'`,
      [JSON.stringify(unusable)],
    )
    const written: string[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk))
      return true
    })
    try {
      await ensurePlatformOperator(pool)
    } finally {
      spy.mockRestore()
    }
    try {
      const events = written.map((line) => (JSON.parse(line) as { event?: string }).event)
      expect(events).toContain('platform_operator_stored_hash_unusable')
      expect(events).not.toContain('platform_operator_password_rotated_out_of_env')
      expect((await pool.query<{ password_hash: unknown }>(select)).rows[0]?.password_hash).toEqual(
        unusable,
      )
    } finally {
      await pool.query(
        `UPDATE platform_operators SET password_hash = $1 WHERE LOWER(username) = 'platform'`,
        [JSON.stringify(original)],
      )
    }
  })
})
