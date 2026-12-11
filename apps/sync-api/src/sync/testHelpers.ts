import { randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import type pg from 'pg'
import { createApp } from '../app.js'
import { createPool, runMigrations, databaseUrl } from '../db/db.js'
import { ensurePlatformOperator } from '../platform/bootstrap.js'
import { resetS3ClientForTests } from '../storage/s3.js'
import { requireDatabase } from '../test/support.js'
import { mintPersonSession, PERSON_SESSION_HEADER } from '../auth/personSession.js'

export const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

export const TEST_ENROLL_SECRET = 'test-enroll-secret-32-characters-long'
export const TEST_PLATFORM_PASS = 'test-platform-pass-min16'
export const TEST_AUTHOR = '00000000-0000-4000-8000-0000000000a1'
const TEST_PAYLOAD_SECRET = 'test-payload-secret-min32-characters!!'
/** Bound clinical user for the default boot fixture (matches INSERT below). */
export const TEST_MAIN_USER = '00000000-0000-4000-8000-0000000000a0'

/**
 * Shared setup for the sync-api PostgreSQL integration suites: one pool per test file on the file's
 * own database, and facilities seeded the way the product creates them.
 */

/** Device + person-session headers for mutating routes. */
export function syncAuthHeaders(
  token: string,
  personSession: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    [PERSON_SESSION_HEADER]: personSession,
    ...extra,
  }
}

/**
 * The test file's pool on its own database (vitest.setup.ts), with the server's test settings and
 * the platform operator seeded. Open it once per file in `beforeAll`; end it in `afterAll`.
 */
export async function openTestPool(): Promise<pg.Pool> {
  delete process.env.S3_ENDPOINT
  delete process.env.S3_BUCKET
  delete process.env.S3_ACCESS_KEY
  delete process.env.S3_SECRET_KEY
  resetS3ClientForTests()
  process.env.DATABASE_URL = TEST_DB
  process.env.SYNC_ENROLL_SECRET = TEST_ENROLL_SECRET
  process.env.SYNC_PAYLOAD_SECRET = TEST_PAYLOAD_SECRET
  process.env.SYNC_EXPOSE_DEV_ENROLL_SECRET = 'true'
  process.env.PLATFORM_OPERATOR_USERNAME = 'platform'
  process.env.PLATFORM_OPERATOR_PASSWORD = TEST_PLATFORM_PASS

  const pool = createPool()
  await requireDatabase(pool)
  // A no-op on the file's database, cloned from a migrated template; it still migrates a database
  // a developer pointed the suite at by hand.
  await runMigrations(pool)
  await ensurePlatformOperator(pool)
  return pool
}

/**
 * A facility with one workstation signed in as a Physician (`TEST_MAIN_USER`), exactly as facility
 * login leaves it, and an account for the canonical test author (`TEST_AUTHOR`). Fresh ids by
 * default, so each test can have a facility of its own and depend on no other test.
 */
export async function seedSignedInSite(
  pool: pg.Pool,
  ids: { siteId?: string; deviceId?: string } = {},
): Promise<{ siteId: string; deviceId: string; token: string; personSession: string }> {
  const siteId = ids.siteId ?? `test-site-${randomUUID()}`
  const deviceId = ids.deviceId ?? randomUUID()
  const app = createApp(pool)
  const enroll = await app.request('/api/v1/enroll', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET,
    },
    body: JSON.stringify({
      siteId,
      siteName: 'CSCOM Test',
      codePrefix: 'CSK',
      deviceId,
      deviceLabel: 'Poste test',
    }),
  })
  expect(enroll.status).toBe(200)
  const body = (await enroll.json()) as { token: string }
  // Legacy enroll now writes DEFAULT_SITE_SECURITY (MFA on). Suites that are not about MFA
  // need a password-only door; the MFA suite provisions its own site. Same opt-out as
  // facility.test.ts uses after platform provisioning.
  await pool.query(
    `UPDATE sites
        SET security_settings = security_settings || '{"mfaNewDeviceEnabled":false,"mfaMandatory":false}'::jsonb
      WHERE id = $1`,
    [siteId],
  )

  // Bind the workstation to a signed-in clinical user, exactly as facility login does in real use,
  // so the fail-closed RBAC guards see a role. Without this every read/write below would be
  // refused as a role-less device.
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, 'main-medecin', 'Main Physician', 'Physician', $3)
     ON CONFLICT (site_id, user_id) DO NOTHING`,
    [siteId, TEST_MAIN_USER, JSON.stringify({ salt: 's', hash: 'h', iterations: 1 })],
  )
  await pool.query('UPDATE devices SET user_id = $1 WHERE id = $2', [TEST_MAIN_USER, deviceId])
  // The canonical test author has an account too, as one an administrator created: a `User` change
  // may repeat the role its account holds, and only `user:manage` may change it.
  await seedFacilityAccount(pool, siteId, TEST_AUTHOR, 'Physician')

  const person = await mintPersonSession({ userId: TEST_MAIN_USER, siteId, deviceId })
  return { siteId, deviceId, token: body.token, personSession: person.token }
}

/** {@link openTestPool} and one {@link seedSignedInSite} with the given ids. */
export async function bootSyncApiFixture(args: {
  siteId: string
  deviceId: string
}): Promise<{ pool: pg.Pool; token: string; personSession: string }> {
  const pool = await openTestPool()
  const { token, personSession } = await seedSignedInSite(pool, args)
  return { pool, token, personSession }
}

/**
 * The server account (`facility_users`) of a test author, as an administrator would have created it.
 *
 * The account row is what the server trusts for a person's role. A `User` change that names a role
 * is measured against it (`User.role` in `PRIVILEGED_FIELD_RULES`): repeating the account's role is
 * a workstation recording who signed in, anything else needs `user:manage`. The same holds for its
 * name and login (`User.name`, `User.username`), unless the person changes their own account. A
 * suite that pushes a `User` bootstrap for an author therefore seeds that author's account first,
 * under the name and the login ({@link accountUsername}) the record repeats.
 */
/** The login {@link seedFacilityAccount} gives an account, for the records that must repeat it. */
export function accountUsername(userId: string): string {
  return `account-${userId.slice(-12)}`
}

export async function seedFacilityAccount(
  pool: pg.Pool,
  siteId: string,
  userId: string,
  role: string,
  name: string = role,
): Promise<void> {
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (site_id, user_id) DO NOTHING`,
    [
      siteId,
      userId,
      accountUsername(userId),
      name,
      role,
      JSON.stringify({ salt: 's', hash: 'h', iterations: 1 }),
    ],
  )
}

/**
 * Binds a device to a signed-in user with a role, exactly as facility login does, then returns
 * the device bearer token AND a person-session JWT.
 */
export async function bindDeviceToRole(
  pool: pg.Pool,
  siteId: string,
  device: string,
  user: string,
  role: string,
): Promise<{ token: string; personSession: string }> {
  const app = createApp(pool)
  const res = await app.request('/api/v1/enroll', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET,
    },
    body: JSON.stringify({ siteId, siteName: 'CSCOM Test', codePrefix: 'CSK', deviceId: device }),
  })
  expect(res.status).toBe(200)
  const deviceToken = ((await res.json()) as { token: string }).token
  // Username must be UNIQUE per site: derive it from the user id, not the role, or two devices of
  // the same role collide on (site_id, username).
  const username = `${role.toLowerCase()}-${user.slice(-8)}`
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (site_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [siteId, user, username, role, role, JSON.stringify({ salt: 's', hash: 'h', iterations: 1 })],
  )
  await pool.query('UPDATE devices SET user_id = $1 WHERE id = $2', [user, device])
  const person = await mintPersonSession({ userId: user, siteId, deviceId: device })
  return { token: deviceToken, personSession: person.token }
}
