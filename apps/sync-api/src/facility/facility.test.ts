import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { hashPassword } from '@kenelafia/api-contract'
import type {
  CreateSiteResponse,
  FacilityLoginResponse,
  PlatformLoginResponse,
  PushChangesRequest,
  WireChange,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { mintPersonSession, STEP_UP_MAX_AGE_SEC } from '../auth/personSession.js'
import { enrollRateLimiter, loginRateLimiter } from '../runtime/rateLimit.js'
import { TEST_ENROLL_SECRET, openTestPool, syncAuthHeaders } from '../sync/testHelpers.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

// Sign-in and enrolment are paced per client IP, and every request of this file comes from the
// same one: without a fresh budget per test, whichever test ran after the file's sixtieth sign-in
// would be refused for a reason that is not its own.
beforeEach(() => {
  loginRateLimiter.reset()
  enrollRateLimiter.reset()
})

afterAll(async () => {
  await pool.end()
})

const JSON_HEADERS = { 'Content-Type': 'application/json' }

interface Account {
  userId: string
  username: string
  password: string
}

interface Facility {
  siteId: string
  installationKey: string
  admin: Account
}

/** The two credentials a signed-in workstation sends: its device bearer and the person session. */
type Session = Pick<FacilityLoginResponse, 'deviceToken' | 'personSession'>

/**
 * A facility as the platform operator provisions it, with its ItAdmin bootstrap administrator. New
 * sites require a second factor; this suite signs in with a password only, so the
 * mandate is turned off and every other security default is left as the site was created.
 */
async function newFacility(): Promise<Facility> {
  const app = createApp(pool)
  const operator = await app.request('/api/v1/platform/login', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      username: process.env.PLATFORM_OPERATOR_USERNAME,
      password: process.env.PLATFORM_OPERATOR_PASSWORD,
    }),
  })
  expect(operator.status).toBe(200)
  const { token } = (await operator.json()) as PlatformLoginResponse
  const admin = { username: `admin-${randomUUID().slice(0, 8)}`, password: 'AdminTest2026!' }
  const created = await app.request('/api/v1/platform/sites', {
    method: 'POST',
    headers: { ...JSON_HEADERS, Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      name: 'Facility Auth Test',
      codePrefix: 'FAT',
      timeZone: 'Africa/Bamako',
      bootstrapAdmin: { name: 'Admin Facility', ...admin, role: 'ItAdmin' },
    }),
  })
  expect(created.status).toBe(201)
  const provisioned = (await created.json()) as CreateSiteResponse
  await pool.query(
    `UPDATE sites
        SET security_settings = security_settings || '{"mfaNewDeviceEnabled":false,"mfaMandatory":false}'::jsonb
      WHERE id = $1`,
    [provisioned.site.siteId],
  )
  return {
    siteId: provisioned.site.siteId,
    installationKey: provisioned.installationKey,
    admin: { userId: provisioned.bootstrapAdmin.userId, ...admin },
  }
}

/** A facility account with a real password, as an administrator would have created it. */
async function addAccount(
  siteId: string,
  {
    role = 'Physician',
    username = `user-${randomUUID().slice(0, 8)}`,
    password = 'AccountTest2026!',
  } = {},
): Promise<Account> {
  const userId = randomUUID()
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      siteId,
      userId,
      username,
      `Account ${username}`,
      role,
      JSON.stringify(await hashPassword(password)),
    ],
  )
  return { userId, username, password }
}

async function login(body: Record<string, unknown>): Promise<Response> {
  return createApp(pool).request('/api/v1/facility/login', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  })
}

/** `account` signs in at `siteId` on a workstation (a new one by default). */
function loginAs(siteId: string, account: Account, deviceId: string = randomUUID()) {
  return login({ siteId, username: account.username, password: account.password, deviceId })
}

/** {@link loginAs}, for a test whose subject is not the sign-in itself. */
async function signIn(
  siteId: string,
  account: Account,
  deviceId: string = randomUUID(),
): Promise<FacilityLoginResponse> {
  const res = await loginAs(siteId, account, deviceId)
  expect(res.status).toBe(200)
  return (await res.json()) as FacilityLoginResponse
}

async function renew(session: Session): Promise<Response> {
  return createApp(pool).request('/api/v1/facility/session/renew', {
    method: 'POST',
    headers: syncAuthHeaders(session.deviceToken, session.personSession),
  })
}

async function revokeDevice(admin: Session, deviceId: string): Promise<Response> {
  return createApp(pool).request(`/api/v1/facility/devices/${deviceId}`, {
    method: 'DELETE',
    headers: syncAuthHeaders(admin.deviceToken, admin.personSession),
  })
}

async function codeOf(res: Response): Promise<string> {
  return ((await res.json()) as { code: string }).code
}

describe('facility auth API', () => {
  it('signs a new workstation in with the installation key alone and enrolls it', async () => {
    const facility = await newFacility()

    const res = await login({
      username: facility.admin.username,
      password: facility.admin.password,
      deviceId: randomUUID(),
      deviceLabel: 'Test poste',
      installationKey: facility.installationKey,
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as FacilityLoginResponse
    expect(body.site.siteId).toBe(facility.siteId)
    expect(body.user.username).toBe(facility.admin.username)
    expect(body.deviceToken.length).toBeGreaterThan(20)
    expect(body.personSession.split('.')).toHaveLength(3)
    // The recovery key is on from the site's creation (anti-lockout): nothing here turned it on.
    expect(body.site.security.recoveryKeyEnabled).toBe(true)
  })

  it('logs in with identifier and password on a new device, without an installation key', async () => {
    const facility = await newFacility()

    const res = await loginAs(facility.siteId, facility.admin)

    expect(res.status).toBe(200)
    const body = (await res.json()) as FacilityLoginResponse
    expect(body.site.siteId).toBe(facility.siteId)
    expect(body.deviceToken.length).toBeGreaterThan(20)
  })

  it('resolves the facility from the username when the request names no site and no key', async () => {
    const facility = await newFacility()

    const res = await login({
      username: facility.admin.username,
      password: facility.admin.password,
      deviceId: randomUUID(),
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as FacilityLoginResponse
    expect(body.site.siteId).toBe(facility.siteId)
    expect(body.user.username).toBe(facility.admin.username)
  })

  it('an unknown username without a site id is invalid credentials, not a missing site', async () => {
    const res = await login({
      username: `nobody-${randomUUID().slice(0, 8)}`,
      password: 'AdminTest2026!',
      deviceId: randomUUID(),
    })

    expect(res.status).toBe(401)
    expect(await codeOf(res)).toBe('auth.invalid_credentials')
  })

  it('when the same username exists on two sites, the password selects the site', async () => {
    const [siteA, siteB] = [await newFacility(), await newFacility()]
    const username = `shared-${randomUUID().slice(0, 8)}`
    await addAccount(siteA.siteId, { username, password: 'SharedPassA2026!' })
    await addAccount(siteB.siteId, { username, password: 'SharedPassB2026!' })

    const a = await login({ username, password: 'SharedPassA2026!', deviceId: randomUUID() })
    const b = await login({ username, password: 'SharedPassB2026!', deviceId: randomUUID() })

    expect(a.status).toBe(200)
    expect(((await a.json()) as FacilityLoginResponse).site.siteId).toBe(siteA.siteId)
    expect(b.status).toBe(200)
    expect(((await b.json()) as FacilityLoginResponse).site.siteId).toBe(siteB.siteId)
  })

  it('allows subsequent login without installation key on enrolled device', async () => {
    const facility = await newFacility()
    const deviceId = randomUUID()
    const enrolment = await login({
      username: facility.admin.username,
      password: facility.admin.password,
      deviceId,
      installationKey: facility.installationKey,
    })

    const res = await loginAs(facility.siteId, facility.admin, deviceId)

    expect(enrolment.status).toBe(200)
    expect(res.status).toBe(200)
    const body = (await res.json()) as FacilityLoginResponse
    expect(body.site.siteId).toBe(facility.siteId)
    expect(body.user.username).toBe(facility.admin.username)
    expect(body.deviceToken.length).toBeGreaterThan(20)
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM devices WHERE id = $1 AND site_id = $2',
      [deviceId, facility.siteId],
    )
    expect(rows).toHaveLength(1)
  })

  it('rejects a wrong password and hands out no session', async () => {
    const facility = await newFacility()

    const res = await loginAs(facility.siteId, { ...facility.admin, password: 'wrong-password-here' })

    expect(res.status).toBe(401)
    const body = (await res.json()) as Partial<FacilityLoginResponse> & { code: string }
    expect(body.code).toBe('auth.invalid_credentials')
    expect(body.deviceToken).toBeUndefined()
    expect(body.personSession).toBeUndefined()
  })

  /** The device inventory: an authenticated route the bootstrap ItAdmin is allowed (admin:sync). */
  async function listDevices(session: Session): Promise<Response> {
    return createApp(pool).request('/api/v1/facility/devices', {
      headers: syncAuthHeaders(session.deviceToken, session.personSession),
    })
  }

  /** Suspension as a platform operator leaves it: the device rows and their tokens stay intact. */
  async function setSiteStatus(siteId: string, status: 'active' | 'suspended'): Promise<void> {
    await pool.query('UPDATE sites SET status = $2 WHERE id = $1', [siteId, status])
  }

  it('a SUSPENDED site stops an already-enrolled device with site.suspended (#audit)', async () => {
    const facility = await newFacility()
    const session = await signIn(facility.siteId, facility.admin)
    const active = await listDevices(session)

    await setSiteStatus(facility.siteId, 'suspended')
    const suspended = await listDevices(session)

    expect(active.status).toBe(200)
    // authMiddleware refuses BEFORE the route runs: suspension must stop sync/pull/audit, not just
    // new logins.
    expect(suspended.status).toBe(403)
    expect(await codeOf(suspended)).toBe('site.suspended')
  })

  it('reactivating a suspended site restores its enrolled device without re-enrolment', async () => {
    const facility = await newFacility()
    const session = await signIn(facility.siteId, facility.admin)
    await setSiteStatus(facility.siteId, 'suspended')
    const suspended = await listDevices(session)

    await setSiteStatus(facility.siteId, 'active')
    const restored = await listDevices(session)

    expect(suspended.status).toBe(403)
    expect(restored.status).toBe(200)
  })

  /**
   * Server-side RBAC on POST /facility/users: the schema binds the token to the user who signed
   * in, so the role is resolved from the DATABASE and enforced here, rather than trusted from the
   * request body.
   */
  describe('POST /users — who is allowed to create an account', () => {
    function postUser(token: string, personSession: string, body: Record<string, unknown>) {
      return createApp(pool).request('/api/v1/facility/users', {
        method: 'POST',
        headers: syncAuthHeaders(token, personSession, JSON_HEADERS),
        body: JSON.stringify(body),
      })
    }

    async function storedRole(siteId: string, userId: string): Promise<string[]> {
      const { rows } = await pool.query<{ role: string }>(
        'SELECT role FROM facility_users WHERE site_id = $1 AND user_id = $2',
        [siteId, userId],
      )
      return rows.map((row) => row.role)
    }

    async function replaceOwnPassword(
      session: { deviceToken: string; personSession: string },
      account: { userId: string; username: string },
      next: { name: string; role: string; password: string },
    ) {
      return postUser(session.deviceToken, session.personSession, {
        userId: account.userId,
        username: account.username,
        name: next.name,
        role: next.role,
        passwordHash: await hashPassword(next.password),
      })
    }

    it('an ADMIN can create a physician account', async () => {
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)
      const physicianId = randomUUID()
      const username = `physician-${randomUUID().slice(0, 8)}`

      const res = await postUser(admin.deviceToken, admin.personSession, {
        userId: physicianId,
        username,
        name: 'Soignant Test',
        role: 'Physician',
        passwordHash: await hashPassword('SoignantTest2026!'),
      })

      expect(res.status).toBe(200)
      const { rows } = await pool.query<{ username: string; role: string }>(
        'SELECT username, role FROM facility_users WHERE site_id = $1 AND user_id = $2',
        [facility.siteId, physicianId],
      )
      expect(rows).toEqual([{ username, role: 'Physician' }])
    })

    it('answers 409 user.username_taken when another account of the facility holds the identifier', async () => {
      // Two workstations create an account under the same identifier: the second push must be
      // told so by name, not see a 500 from the unique index.
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)
      const username = `desk-${randomUUID().slice(0, 8)}`
      const first = await postUser(admin.deviceToken, admin.personSession, {
        userId: randomUUID(),
        username,
        name: 'Accueil Un',
        role: 'MedicalSecretary',
        passwordHash: await hashPassword('AccueilUn2026!'),
      })
      const secondId = randomUUID()

      const second = await postUser(admin.deviceToken, admin.personSession, {
        userId: secondId,
        username: username.toUpperCase(),
        name: 'Accueil Deux',
        role: 'MedicalSecretary',
        passwordHash: await hashPassword('AccueilDeux2026!'),
      })

      expect(first.status).toBe(200)
      expect(second.status).toBe(409)
      expect(await codeOf(second)).toBe('user.username_taken')
      expect(await storedRole(facility.siteId, secondId)).toEqual([])
    })

    it('refuses a client-supplied Argon2id hash below the memory floor and does not store it (#341)', async () => {
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)
      const targetId = randomUUID()
      // Under Vitest the Argon2id time cost is 1, so `{iterations: 1}` is no longer sabotage —
      // gut the memory parameter instead (product floor is 19 MiB; test floor is 8 KiB).
      const sabotaged = { ...(await hashPassword('SabotagePass2026!')), memory: 1 }

      const res = await postUser(admin.deviceToken, admin.personSession, {
        userId: targetId,
        username: `sab-${randomUUID().slice(0, 6)}`,
        name: 'Sabotage',
        role: 'Physician',
        passwordHash: sabotaged,
      })

      expect(res.status).toBe(400)
      expect(await codeOf(res)).toBe('validation.failed')
      expect(await storedRole(facility.siteId, targetId)).toEqual([])
    })

    it('refuses an unknown role and does not store it', async () => {
      // The column is free text and downstream is fail-closed (unknown role → zero permissions),
      // but that failure is SILENT: the account would exist, look provisioned, and be unable to do
      // anything. The write boundary must say so instead — `isRole` at the route.
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)
      const targetId = randomUUID()

      const res = await postUser(admin.deviceToken, admin.personSession, {
        userId: targetId,
        username: `rolefree-${randomUUID().slice(0, 6)}`,
        name: 'Unknown Role',
        role: 'SuperAdmin',
        passwordHash: await hashPassword('UnknownRole2026!'),
      })

      expect(res.status).toBe(400)
      expect(await codeOf(res)).toBe('validation.failed')
      expect(await storedRole(facility.siteId, targetId)).toEqual([])
    })

    it('a PHYSICIAN can NOT promote themselves to administrator', async () => {
      const facility = await newFacility()
      const physician = await addAccount(facility.siteId, { role: 'Physician' })
      const session = await signIn(facility.siteId, physician)

      const res = await postUser(session.deviceToken, session.personSession, {
        userId: physician.userId, // their own account…
        username: physician.username,
        name: 'Soignant Test',
        role: 'ItAdmin', // …with an upgraded role
        passwordHash: await hashPassword(physician.password),
      })

      expect(res.status).toBe(403)
      expect(await codeOf(res)).toBe('auth.role_change_forbidden')
      // The role in the database has not moved.
      expect(await storedRole(facility.siteId, physician.userId)).toEqual(['Physician'])
    })

    it('a PHYSICIAN can NOT create someone else’s account', async () => {
      const facility = await newFacility()
      const physician = await addAccount(facility.siteId, { role: 'Physician' })
      const session = await signIn(facility.siteId, physician)
      const intruderId = randomUUID()

      const res = await postUser(session.deviceToken, session.personSession, {
        userId: intruderId,
        username: `intrus-${randomUUID().slice(0, 6)}`,
        name: 'Intrus',
        role: 'ItAdmin',
        passwordHash: await hashPassword('IntrusPass2026!'),
      })

      expect(res.status).toBe(403)
      expect(await codeOf(res)).toBe('auth.role_required')
      expect(await storedRole(facility.siteId, intruderId)).toEqual([])
    })

    it('a PHYSICIAN can update THEIR OWN account (password self-service)', async () => {
      const facility = await newFacility()
      const physician = await addAccount(facility.siteId, { role: 'Physician' })
      const deviceId = randomUUID()
      const session = await signIn(facility.siteId, physician, deviceId)
      const newPassword = 'NouveauMotDePasse2026!'

      const res = await replaceOwnPassword(session, physician, {
        name: 'Soignant Test',
        role: 'Physician',
        password: newPassword,
      })
      const oldLogin = await loginAs(facility.siteId, physician, deviceId)
      const newLogin = await loginAs(facility.siteId, { ...physician, password: newPassword }, deviceId)

      expect(res.status).toBe(200)
      // Old password no longer works; new password does.
      expect(oldLogin.status).toBe(401)
      expect(newLogin.status).toBe(200)
      expect(((await newLogin.json()) as FacilityLoginResponse).user.username).toBe(physician.username)
    })

    it('the first administrator signs in with the password they chose, never again with the first one', async () => {
      const facility = await newFacility()
      const session = await signIn(facility.siteId, facility.admin)
      const chosen = { ...facility.admin, password: 'ChosenByTheAdmin2026!' }
      const changed = await replaceOwnPassword(session, facility.admin, {
        name: 'Admin Facility',
        role: 'ItAdmin',
        password: chosen.password,
      })
      expect(changed.status).toBe(200)

      const withTheFirst = await loginAs(facility.siteId, facility.admin)
      expect(withTheFirst.status).toBe(401)
      expect(await codeOf(withTheFirst)).toBe('auth.invalid_credentials')
      // Nor by identifier alone, where the server finds the facility itself.
      const byIdentifier = await login({
        username: facility.admin.username,
        password: facility.admin.password,
        deviceId: randomUUID(),
      })
      expect(byIdentifier.status).toBe(401)

      expect((await loginAs(facility.siteId, chosen)).status).toBe(200)
    })

    it('the first administrator given another role keeps it, whatever password is tried', async () => {
      const facility = await newFacility()
      await pool.query(
        `UPDATE facility_users SET role = 'Physician', password_hash = $3::jsonb
          WHERE site_id = $1 AND user_id = $2`,
        [
          facility.siteId,
          facility.admin.userId,
          JSON.stringify(await hashPassword('ChosenByTheAdmin2026!')),
        ],
      )

      expect((await loginAs(facility.siteId, facility.admin)).status).toBe(401)
      expect(await storedRole(facility.siteId, facility.admin.userId)).toEqual(['Physician'])
    })

    it('a workstation enrolled WITHOUT a user (shared secret) can create no account', async () => {
      /**
       * Enrolling with the shared secret performs NO user login, so the device holds no role.
       * This path only exists in dev/demo (legacyEnrollEnabled() requires
       * SYNC_EXPOSE_DEV_ENROLL_SECRET AND non-production; `openTestPool` turns it on) — in
       * production every device goes through facilityLogin and therefore always carries a user.
       * We still pin the fail-closed behaviour: no user ⇒ no role ⇒ no account creation.
       */
      const facility = await newFacility()
      const enroll = await createApp(pool).request('/api/v1/enroll', {
        method: 'POST',
        headers: { ...JSON_HEADERS, 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
        body: JSON.stringify({
          siteId: facility.siteId,
          siteName: 'Facility Auth Test',
          codePrefix: 'FAT',
          deviceId: randomUUID(),
          deviceLabel: 'Poste sans utilisateur',
        }),
      })
      expect(enroll.status).toBe(200)
      const anonToken = ((await enroll.json()) as { token: string }).token
      const ghostId = randomUUID()
      const accountsBefore = await pool.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM facility_users WHERE site_id = $1',
        [facility.siteId],
      )

      // No real person session — enroll never mints one. Gate must still refuse.
      const res = await postUser(anonToken, 'not.a.person.session', {
        userId: ghostId,
        username: `anon-${randomUUID().slice(0, 6)}`,
        name: 'Compte fantôme',
        role: 'ItAdmin',
        passwordHash: await hashPassword('FantomePass2026!'),
      })

      expect(res.status).toBe(401)
      expect(await codeOf(res)).toMatch(/^auth\./)
      const accountsAfter = await pool.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM facility_users WHERE site_id = $1',
        [facility.siteId],
      )
      expect(accountsAfter.rows[0].n).toBe(accountsBefore.rows[0].n)
      expect(await storedRole(facility.siteId, ghostId)).toEqual([])
    })
  })

  // The MFA sign-in, enrolment and administration flows have their own suite, with their own site
  // and people (`mfa/mfa.test.ts`): an enrolled administrator here would turn every later sign-in
  // of this suite into a challenge.

  describe('PATCH /site-config — the server home for post-provisioning config (#363)', () => {
    function patchConfig(session: Session, patch: Record<string, unknown>) {
      return createApp(pool).request('/api/v1/facility/site-config', {
        method: 'PATCH',
        headers: syncAuthHeaders(session.deviceToken, session.personSession, JSON_HEADERS),
        body: JSON.stringify(patch),
      })
    }

    const CPN_CONFIG = {
      cpnSchedule: 'WHO8',
      termDays: 287,
      enabledProgrammes: ['cpn', 'malaria'],
      defaultLocale: 'en',
      // The DHIS2 mapping rides the same config home and must round-trip verbatim.
      dhis2Mapping: { orgUnit: 'OU1', dataSet: 'DS1', elementMap: { cpn_total: 'DE_CPN' } },
    }

    it('persists a config patch and returns it, the DHIS2 mapping verbatim', async () => {
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)

      const res = await patchConfig(admin, CPN_CONFIG)

      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        config: {
          cpnSchedule: string
          termDays: number
          dhis2Mapping?: { orgUnit?: string; elementMap?: Record<string, string> }
        }
      }
      expect(body.config.cpnSchedule).toBe('WHO8')
      expect(body.config.termDays).toBe(287)
      expect(body.config.dhis2Mapping?.orgUnit).toBe('OU1')
      expect(body.config.dhis2Mapping?.elementMap).toEqual({ cpn_total: 'DE_CPN' })
    })

    it('a different workstation logging in after the patch receives the saved config (convergence path)', async () => {
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)
      const patched = await patchConfig(admin, CPN_CONFIG)

      // The whole point: a DIFFERENT workstation logging in receives the saved config.
      const other = await signIn(facility.siteId, facility.admin)

      expect(patched.status).toBe(200)
      expect(other.site.config.cpnSchedule).toBe('WHO8')
      expect(other.site.config.enabledProgrammes).toEqual(['cpn', 'malaria'])
      expect(other.site.config.defaultLocale).toBe('en')
      expect(other.site.config.dhis2Mapping).toEqual({
        orgUnit: 'OU1',
        dataSet: 'DS1',
        elementMap: { cpn_total: 'DE_CPN' },
      })
    })

    it('merges per-field — a second patch touching only phone leaves cpnSchedule intact', async () => {
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)
      const first = await patchConfig(admin, { cpnSchedule: 'FANC4', termDays: 280 })

      const res = await patchConfig(admin, { phone: '+223' })

      expect(first.status).toBe(200)
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        config: { cpnSchedule: string; termDays: number; phone?: string }
      }
      expect(body.config.cpnSchedule).toBe('FANC4')
      expect(body.config.termDays).toBe(280)
      expect(body.config.phone).toBe('+223')
    })

    it('rejects a malformed field naming it, and writes nothing (fail-closed boundary)', async () => {
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)
      const first = await patchConfig(admin, { cpnSchedule: 'FANC4' })

      const res = await patchConfig(admin, { termDays: 999, city: 'Demo city' })

      expect(first.status).toBe(200)
      expect(res.status).toBe(400)
      const err = (await res.json()) as { code: string; errors?: { field: string; code: string }[] }
      expect(err.code).toBe('validation.failed')
      expect(err.errors).toEqual([{ field: 'termDays', code: 'validation.invalid_format' }])
      // The whole patch was refused: the valid city in the same body did not land either.
      const later = await signIn(facility.siteId, facility.admin)
      expect(later.site.config.cpnSchedule).toBe('FANC4')
      expect(later.site.config.city).toBeUndefined()
    })

    it('refuses the currency: the amounts already recorded are in it', async () => {
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)

      const res = await patchConfig(admin, { currency: 'EUR' })

      expect(res.status).toBe(400)
      const later = await signIn(facility.siteId, facility.admin)
      expect(later.site.config.currency).toBe('XOF')
    })

    it('refuses moduleFlags on the facility door (operator entitlements only)', async () => {
      const facility = await newFacility()
      const admin = await signIn(facility.siteId, facility.admin)

      const res = await patchConfig(admin, { moduleFlags: { pharmacy: true } })

      expect(res.status).toBe(400)
      const err = (await res.json()) as { code: string; errors?: { field: string; code: string }[] }
      expect(err.errors).toEqual([{ field: 'moduleFlags', code: 'validation.invalid_format' }])
      const later = await signIn(facility.siteId, facility.admin)
      expect(later.site.config.moduleFlags).toEqual(admin.site.config.moduleFlags)
      expect(later.site.config.moduleFlags?.pharmacy).toBeUndefined()
    })
  })

  /**
   * Deactivating a member cuts the server, not only the workstation where it was done.
   *
   * The deactivation travels as the `User` tombstone the administrator's workstation pushes —
   * immediately when online, on its next sync otherwise — and `facility_users.deactivated_at` is
   * what makes every later server request for that member refuse.
   */
  describe('a deactivated member (ETB-04)', () => {
    interface SignedInMember {
      facility: Facility
      admin: FacilityLoginResponse
      adminDevice: string
      member: Account
      memberDevice: string
      memberSession: FacilityLoginResponse
    }

    /** A facility whose administrator and whose member, a Physician, are each signed in on a workstation of their own. */
    async function facilityWithSignedInMember(): Promise<SignedInMember> {
      const facility = await newFacility()
      const adminDevice = randomUUID()
      const admin = await signIn(facility.siteId, facility.admin, adminDevice)
      const member = await addAccount(facility.siteId, { role: 'Physician' })
      const memberDevice = randomUUID()
      const memberSession = await signIn(facility.siteId, member, memberDevice)
      return { facility, admin, adminDevice, member, memberDevice, memberSession }
    }

    function memberLogin({ facility, member, memberDevice }: SignedInMember): Promise<Response> {
      return loginAs(facility.siteId, member, memberDevice)
    }

    /** The server row an administrator's tombstone sets, written directly. */
    async function deactivate({ facility, member }: SignedInMember): Promise<void> {
      await pool.query(
        'UPDATE facility_users SET deactivated_at = now() WHERE site_id = $1 AND user_id = $2',
        [facility.siteId, member.userId],
      )
    }

    /**
     * The administrator's workstation pushing replicated `User` records. Each change carries a fresh
     * HLC from the server's own clock, so no plausibility bound refuses it, and a counter that keeps
     * this workstation's HLCs strictly increasing within one millisecond.
     */
    function adminWorkstation({ facility, admin, adminDevice }: SignedInMember) {
      let counter = 0
      function userChange(
        op: WireChange['op'],
        entityId: string,
        version: number,
        changedFields: string[],
        patch: Record<string, unknown>,
      ): WireChange {
        counter++
        const hlc = `${String(Date.now()).padStart(15, '0')}:${String(counter).padStart(5, '0')}:dev-a`
        return {
          changeId: randomUUID(),
          entityType: 'User',
          entityId,
          category: 'system',
          op,
          version,
          baseVersion: version === 1 ? null : version - 1,
          hlc,
          deviceId: adminDevice,
          siteId: facility.siteId,
          authorId: admin.user.userId,
          wallClock: new Date().toISOString(),
          changedFields,
          patch: {
            id: entityId,
            kind: 'User',
            siteId: facility.siteId,
            version,
            updatedAtHlc: hlc,
            ...patch,
          },
        }
      }
      async function push(changes: WireChange[]): Promise<Response> {
        const body: PushChangesRequest = { siteId: facility.siteId, deviceId: adminDevice, changes }
        return createApp(pool).request('/api/v1/sync/push', {
          method: 'POST',
          headers: syncAuthHeaders(admin.deviceToken, admin.personSession, JSON_HEADERS),
          body: JSON.stringify(body),
        })
      }
      return { userChange, push }
    }

    type AdminWorkstation = ReturnType<typeof adminWorkstation>

    /** Both replicated `User` records on the server: the administrator's own, then the member's. */
    async function replicateUsers(ctx: SignedInMember, station: AdminWorkstation): Promise<void> {
      const res = await station.push([
        station.userChange('create', ctx.admin.user.userId, 1, ['name', 'role'], {
          deletedAt: null,
          del: 0,
          name: 'Admin Facility',
          role: 'ItAdmin',
          username: ctx.facility.admin.username,
        }),
        station.userChange('create', ctx.member.userId, 1, ['name', 'role'], {
          deletedAt: null,
          del: 0,
          name: 'Member Test',
          role: 'Physician',
          username: ctx.member.username,
        }),
      ])
      expect(res.status).toBe(200)
    }

    /** The member's `User` tombstone, as the administrator's workstation pushes a deactivation. */
    function tombstone(ctx: SignedInMember, station: AdminWorkstation): WireChange {
      return station.userChange('delete', ctx.member.userId, 2, ['deletedAt'], {
        deletedAt: new Date().toISOString(),
        deletedBy: ctx.admin.user.userId,
        deleteReason: 'Account deactivated by an administrator',
        del: 1,
      })
    }

    it('a pushed User tombstone refuses the member at once on the workstation they are signed in on', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      const before = await renew(ctx.memberSession)

      const pushed = await station.push([tombstone(ctx, station)])
      const after = await renew(ctx.memberSession)

      expect(before.status).toBe(200)
      expect(pushed.status).toBe(200)
      // A code that names the reason and is not a token failure: re-enrolling must not look like
      // the way round it.
      expect(after.status).toBe(403)
      expect(await codeOf(after)).toBe('auth.user_deactivated')
    })

    it('a pushed User tombstone refuses a fresh sign-in with the right password and mints no session', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      const pushed = await station.push([tombstone(ctx, station)])

      const again = await memberLogin(ctx)

      expect(pushed.status).toBe(200)
      expect(again.status).toBe(403)
      const body = (await again.json()) as { code: string; deviceToken?: string }
      expect(body.code).toBe('auth.user_deactivated')
      expect(body.deviceToken).toBeUndefined()
    })

    it('lifting the User tombstone restores the member’s sign-in and clears the deactivation', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      await station.push([tombstone(ctx, station)])
      const whileDeactivated = await memberLogin(ctx)

      const lifted = await station.push([
        station.userChange(
          'update',
          ctx.member.userId,
          3,
          ['del', 'deletedAt', 'deletedBy', 'deleteReason'],
          {
            deletedAt: null,
            deletedBy: null,
            deleteReason: null,
            del: 0,
          },
        ),
      ])
      const restored = await memberLogin(ctx)

      expect(whileDeactivated.status).toBe(403)
      expect(lifted.status).toBe(200)
      expect(restored.status).toBe(200)
      const { rows } = await pool.query<{ deactivated_at: Date | null }>(
        'SELECT deactivated_at FROM facility_users WHERE site_id = $1 AND user_id = $2',
        [ctx.facility.siteId, ctx.member.userId],
      )
      expect(rows[0]?.deactivated_at).toBeNull()
    })

    async function asMember(
      ctx: SignedInMember,
      path: string,
      init: RequestInit = {},
    ): Promise<Response> {
      return createApp(pool).request(path, {
        ...init,
        headers: syncAuthHeaders(
          ctx.memberSession.deviceToken,
          ctx.memberSession.personSession,
          JSON_HEADERS,
        ),
      })
    }

    const doors: { door: string; knock: (ctx: SignedInMember) => Promise<Response> }[] = [
      { door: 'the sync pull', knock: (ctx) => asMember(ctx, '/api/v1/sync/entities/Patient') },
      {
        door: 'the sync push',
        knock: (ctx) =>
          asMember(ctx, '/api/v1/sync/push', {
            method: 'POST',
            body: JSON.stringify({
              siteId: ctx.facility.siteId,
              deviceId: ctx.memberDevice,
              changes: [],
            }),
          }),
      },
      // No new person session by renewal…
      { door: 'a session renewal', knock: (ctx) => renew(ctx.memberSession) },
      // …nor by signing in again with the right password.
      { door: 'a fresh sign-in with the right password', knock: memberLogin },
    ]

    it.each(doors)(
      'IMMEDIATE REVOKE: a deactivated member holding a live session is refused at $door, with no session minted',
      async ({ knock }) => {
        const ctx = await facilityWithSignedInMember()
        const whileActive = await knock(ctx)

        await deactivate(ctx)
        const res = await knock(ctx)

        // Control: while active, the same credentials are served on the same door.
        expect(whileActive.status).toBe(200)
        expect(res.status).toBe(403)
        const body = (await res.json()) as { code: string; deviceToken?: string; personSession?: string }
        expect(body.code).toBe('auth.user_deactivated')
        expect(body.deviceToken).toBeUndefined()
        expect(body.personSession).toBeUndefined()
      },
    )

    /** The member's last day, as the administrator's workstation pushes it. */
    function lastDay(
      station: AdminWorkstation,
      ctx: SignedInMember,
      version: number,
      day: string | null,
    ) {
      return station.userChange('update', ctx.member.userId, version, ['accessEndsOn'], {
        accessEndsOn: day,
      })
    }

    // Far from today on purpose: the boundary day itself is `accessEndState`'s own test, and a
    // date near today would fail on a run that crosses the facility's midnight.
    const PAST_DAY = '2020-01-01'
    const FAR_DAY = '2099-12-31'

    it.each(doors)(
      'LAST DAY: a member past their last day is refused at $door as an ended access, with no session',
      async ({ knock }) => {
        const ctx = await facilityWithSignedInMember()
        const station = adminWorkstation(ctx)
        await replicateUsers(ctx, station)
        await station.push([lastDay(station, ctx, 2, FAR_DAY)])
        const beforeTheEnd = await knock(ctx)

        await station.push([lastDay(station, ctx, 3, PAST_DAY)])
        const res = await knock(ctx)

        // Control: with a last day still ahead, the same credentials are served on the same door.
        expect(beforeTheEnd.status).toBe(200)
        expect(res.status).toBe(403)
        const body = (await res.json()) as { code: string; deviceToken?: string; personSession?: string }
        expect(body.code).toBe('auth.user_access_ended')
        expect(body.deviceToken).toBeUndefined()
        expect(body.personSession).toBeUndefined()
      },
    )

    it('moving the last day ahead gives the access back with the same password', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      await station.push([lastDay(station, ctx, 2, PAST_DAY)])
      const ended = await memberLogin(ctx)

      await station.push([lastDay(station, ctx, 3, FAR_DAY)])
      const extended = await memberLogin(ctx)
      await station.push([lastDay(station, ctx, 4, null)])
      const open = await memberLogin(ctx)

      expect(ended.status).toBe(403)
      expect(extended.status).toBe(200)
      expect(open.status).toBe(200)
      const { rows } = await pool.query<{ access_ends_on: string | null; deactivated_at: Date | null }>(
        `SELECT access_ends_on::text AS access_ends_on, deactivated_at FROM facility_users
          WHERE site_id = $1 AND user_id = $2`,
        [ctx.facility.siteId, ctx.member.userId],
      )
      // The last day never deactivated the account: clearing it leaves nothing to undo.
      expect(rows[0]).toEqual({ access_ends_on: null, deactivated_at: null })
    })

    it('the member cannot push their own last day further: parked, and the account keeps its date', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      await station.push([lastDay(station, ctx, 2, '2099-01-31')])

      const own = lastDay(station, ctx, 3, FAR_DAY)
      const res = await asMember(ctx, '/api/v1/sync/push', {
        method: 'POST',
        body: JSON.stringify({
          siteId: ctx.facility.siteId,
          deviceId: ctx.memberDevice,
          changes: [{ ...own, deviceId: ctx.memberDevice, authorId: ctx.member.userId }],
        }),
      })

      expect(res.status).toBe(200)
      const body = (await res.json()) as { results: { outcome: string; reason?: string }[] }
      expect(body.results[0]).toMatchObject({ outcome: 'review', reason: 'forbidden_field' })
      const { rows } = await pool.query<{ access_ends_on: string | null }>(
        `SELECT access_ends_on::text AS access_ends_on FROM facility_users WHERE site_id = $1 AND user_id = $2`,
        [ctx.facility.siteId, ctx.member.userId],
      )
      expect(rows[0]?.access_ends_on).toBe('2099-01-31')
    })

    // ── Idle accounts (ADR 0004) ────────────────────────────────────────────────────────────

    /** The facility refuses an account unused for this many days. */
    const IDLE_DELAY = 30

    /**
     * The idle rule on, and an account last used `days` ago: its last sign-in and the start of its
     * delay both that old, as a real account's are.
     */
    async function lastUsed(ctx: SignedInMember, userId: string, days: number): Promise<void> {
      await pool.query(
        `UPDATE sites SET security_settings = security_settings || jsonb_build_object('inactiveAccountDays', $2::int)
          WHERE id = $1`,
        [ctx.facility.siteId, IDLE_DELAY],
      )
      await pool.query(
        `UPDATE facility_users
            SET last_successful_login_at = now() - make_interval(days => $3),
                idle_clock_started_at = now() - make_interval(days => $3)
          WHERE site_id = $1 AND user_id = $2`,
        [ctx.facility.siteId, userId, days],
      )
    }

    function unlock(session: Session, account: Account): Promise<Response> {
      return Promise.resolve(
        createApp(pool).request('/api/v1/facility/session', {
          method: 'POST',
          headers: syncAuthHeaders(session.deviceToken, session.personSession, JSON_HEADERS),
          body: JSON.stringify({ username: account.username, password: account.password }),
        }),
      )
    }

    function reopen(session: Session, userId: string): Promise<Response> {
      return Promise.resolve(
        createApp(pool).request(`/api/v1/facility/users/${userId}/reopen`, {
          method: 'POST',
          headers: syncAuthHeaders(session.deviceToken, session.personSession, JSON_HEADERS),
          body: '{}',
        }),
      )
    }

    async function accountRow(ctx: SignedInMember) {
      const { rows } = await pool.query<{
        deactivated_at: Date | null
        last_successful_login_at: Date | null
      }>(
        `SELECT deactivated_at, last_successful_login_at FROM facility_users
          WHERE site_id = $1 AND user_id = $2`,
        [ctx.facility.siteId, ctx.member.userId],
      )
      return rows[0]
    }

    const passwordDoors: { door: string; knock: (ctx: SignedInMember) => Promise<Response> }[] = [
      { door: 'a fresh sign-in', knock: memberLogin },
      { door: 'an unlock', knock: (ctx) => unlock(ctx.memberSession, ctx.member) },
    ]

    it.each(passwordDoors)(
      'IDLE: $door past the delay is refused with the right password, with no session and no deactivation',
      async ({ knock }) => {
        const ctx = await facilityWithSignedInMember()
        await lastUsed(ctx, ctx.member.userId, IDLE_DELAY - 1)
        const withinTheDelay = await knock(ctx)
        await lastUsed(ctx, ctx.member.userId, IDLE_DELAY + 1)

        const res = await knock(ctx)

        // Control: a day short of the delay, the same credentials are served on the same door.
        expect(withinTheDelay.status).toBe(200)
        expect(res.status).toBe(403)
        const body = (await res.json()) as { code: string; deviceToken?: string; personSession?: string }
        expect(body.code).toBe('auth.account_inactive')
        expect(body.deviceToken).toBeUndefined()
        expect(body.personSession).toBeUndefined()
        expect((await accountRow(ctx))?.deactivated_at).toBeNull()
      },
    )

    it.each(passwordDoors)('IDLE: $door counts as use and starts the delay again', async ({ knock }) => {
      const ctx = await facilityWithSignedInMember()
      await lastUsed(ctx, ctx.member.userId, IDLE_DELAY - 1)

      const res = await knock(ctx)

      expect(res.status).toBe(200)
      const lastSignIn = (await accountRow(ctx))?.last_successful_login_at?.getTime() ?? 0
      expect(Date.now() - lastSignIn).toBeLessThan(60_000)
    })

    it('IDLE: an ordinary edit of the record does not give the access back', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      await lastUsed(ctx, ctx.member.userId, IDLE_DELAY + 1)
      const refused = await memberLogin(ctx)

      const edited = await station.push([
        station.userChange('update', ctx.member.userId, 2, ['name'], { name: 'Member Renamed' }),
      ])
      const again = await memberLogin(ctx)

      expect(await codeOf(refused)).toBe('auth.account_inactive')
      expect(edited.status).toBe(200)
      expect(again.status).toBe(403)
      expect(await codeOf(again)).toBe('auth.account_inactive')
    })

    it('IDLE: an account nobody ever used is refused once the delay has run since its creation', async () => {
      const ctx = await facilityWithSignedInMember()
      const unused = await addAccount(ctx.facility.siteId, { role: 'Nurse' })
      await lastUsed(ctx, unused.userId, IDLE_DELAY + 1)
      await pool.query(
        'UPDATE facility_users SET last_successful_login_at = NULL WHERE site_id = $1 AND user_id = $2',
        [ctx.facility.siteId, unused.userId],
      )

      const res = await loginAs(ctx.facility.siteId, unused)

      expect(res.status).toBe(403)
      expect(await codeOf(res)).toBe('auth.account_inactive')
    })

    it('IDLE: never refuses an account manager, who must stay able to reopen the others', async () => {
      const ctx = await facilityWithSignedInMember()
      await lastUsed(ctx, ctx.admin.user.userId, IDLE_DELAY * 10)

      const res = await loginAs(ctx.facility.siteId, ctx.facility.admin)

      expect(res.status).toBe(200)
    })

    it('IDLE: an account manager reopens the account: same password, the last sign-in untouched, one journal row', async () => {
      const ctx = await facilityWithSignedInMember()
      await lastUsed(ctx, ctx.member.userId, IDLE_DELAY + 1)
      const before = (await accountRow(ctx))?.last_successful_login_at
      const refused = await memberLogin(ctx)

      const reopened = await reopen(ctx.admin, ctx.member.userId)
      const shownAfter = (await accountRow(ctx))?.last_successful_login_at
      const again = await memberLogin(ctx)

      expect(refused.status).toBe(403)
      expect(reopened.status).toBe(200)
      // A reopening is not a sign-in: the roster must not show one that never happened.
      expect(shownAfter).toEqual(before)
      expect(again.status).toBe(200)
      const { rows } = await pool.query<{ user_id: string; target_type: string; target_id: string }>(
        `SELECT user_id, target_type, target_id FROM access_audit
          WHERE site_id = $1 AND action = 'account.reopen'`,
        [ctx.facility.siteId],
      )
      expect(rows).toEqual([
        { user_id: ctx.admin.user.userId, target_type: 'User', target_id: ctx.member.userId },
      ])
    })

    it('IDLE: reopening takes user:manage, a well-formed id and an account of this facility', async () => {
      const ctx = await facilityWithSignedInMember()
      const other = await facilityWithSignedInMember()

      const byColleague = await reopen(ctx.memberSession, ctx.member.userId)
      const malformed = await reopen(ctx.admin, 'not-a-uuid')
      const elsewhere = await reopen(ctx.admin, other.member.userId)

      expect(byColleague.status).toBe(403)
      expect(await codeOf(byColleague)).toBe('auth.role_required')
      expect(malformed.status).toBe(400)
      expect(elsewhere.status).toBe(404)
      expect(await codeOf(elsewhere)).toBe('user.not_found')
    })

    it('IDLE: reopening takes a recent password proof, not only a live session', async () => {
      const ctx = await facilityWithSignedInMember()
      await lastUsed(ctx, ctx.member.userId, IDLE_DELAY + 1)
      const stale = await mintPersonSession({
        userId: ctx.admin.user.userId,
        siteId: ctx.facility.siteId,
        deviceId: ctx.adminDevice,
        authTimeSec: Math.floor(Date.now() / 1000) - (STEP_UP_MAX_AGE_SEC + 60),
      })

      const refused = await reopen({ ...ctx.admin, personSession: stale.token }, ctx.member.userId)
      const stillClosed = await memberLogin(ctx)

      expect(refused.status).toBe(401)
      expect(await codeOf(refused)).toBe('auth.step_up_required')
      expect(await codeOf(stillClosed)).toBe('auth.account_inactive')
    })

    it('IDLE: moving the last day ahead gives the access back even past the idle delay (ADR 0001)', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      await station.push([lastDay(station, ctx, 2, PAST_DAY)])
      await lastUsed(ctx, ctx.member.userId, IDLE_DELAY + 1)
      const ended = await memberLogin(ctx)

      await station.push([lastDay(station, ctx, 3, FAR_DAY)])
      const extended = await memberLogin(ctx)

      expect(await codeOf(ended)).toBe('auth.user_access_ended')
      expect(extended.status).toBe(200)
    })

    it('IDLE: shortening a last day does not give an idle account its access back', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      await station.push([lastDay(station, ctx, 2, FAR_DAY)])
      await lastUsed(ctx, ctx.member.userId, IDLE_DELAY + 1)

      await station.push([lastDay(station, ctx, 3, '2099-01-31')])
      const res = await memberLogin(ctx)

      expect(res.status).toBe(403)
      expect(await codeOf(res)).toBe('auth.account_inactive')
    })

    it('IDLE: a reactivated member has a full delay ahead, and no sign-in they did not make', async () => {
      const ctx = await facilityWithSignedInMember()
      const station = adminWorkstation(ctx)
      await replicateUsers(ctx, station)
      await station.push([tombstone(ctx, station)])
      await lastUsed(ctx, ctx.member.userId, IDLE_DELAY + 1)
      const before = (await accountRow(ctx))?.last_successful_login_at

      await station.push([
        station.userChange(
          'update',
          ctx.member.userId,
          3,
          ['del', 'deletedAt', 'deletedBy', 'deleteReason'],
          { deletedAt: null, deletedBy: null, deleteReason: null, del: 0 },
        ),
      ])
      const shownAfter = (await accountRow(ctx))?.last_successful_login_at
      const res = await memberLogin(ctx)

      expect(shownAfter).toEqual(before)
      expect(res.status).toBe(200)
    })

    it('IDLE: the roster names the accounts the server refuses, and only those', async () => {
      const ctx = await facilityWithSignedInMember()
      await lastUsed(ctx, ctx.member.userId, IDLE_DELAY + 1)

      const res = await createApp(pool).request('/api/v1/facility/mfa/users', {
        headers: syncAuthHeaders(ctx.admin.deviceToken, ctx.admin.personSession),
      })

      expect(res.status).toBe(200)
      const { users } = (await res.json()) as { users: { userId: string; idle: boolean }[] }
      const idle = users.filter((u) => u.idle).map((u) => u.userId)
      expect(users).toHaveLength(2)
      expect(idle).toEqual([ctx.member.userId])
    })

    it('unreadable security settings refuse an unlock rather than reading as "no idle rule"', async () => {
      const ctx = await facilityWithSignedInMember()
      await pool.query(
        `UPDATE sites SET security_settings = security_settings || '{"inactiveAccountDays":"soon"}'::jsonb
          WHERE id = $1`,
        [ctx.facility.siteId],
      )

      const res = await unlock(ctx.memberSession, ctx.member)

      expect(res.status).toBeGreaterThanOrEqual(400)
      expect(await codeOf(res)).toBe('site.security_corrupt')
    })

    it('cuts the person, not the workstation: another member signing in on it is served', async () => {
      // The member signed in on their workstation, so the device is bound to them until someone
      // else signs in on it.
      const ctx = await facilityWithSignedInMember()
      await deactivate(ctx)
      const refused = await memberLogin(ctx)

      // The administrator signs in on the member's workstation: the device re-binds to them.
      const adminLogin = await loginAs(ctx.facility.siteId, ctx.facility.admin, ctx.memberDevice)
      const renewed = await renew((await adminLogin.json()) as FacilityLoginResponse)

      expect(refused.status).toBe(403)
      expect(adminLogin.status).toBe(200)
      expect(renewed.status).toBe(200)
    })
  })

  /**
   * A revoked workstation is told so, and erases what it holds, instead of reading an unknown
   * token and trying to enrol again.
   */
  describe('a revoked workstation (SEC-04)', () => {
    it('answers the revoked token `auth.device_revoked`', async () => {
      const facility = await newFacility()
      const office = await signIn(facility.siteId, facility.admin)
      const tabletId = randomUUID()
      const tablet = await signIn(facility.siteId, facility.admin, tabletId)
      const before = await renew(tablet)

      const revoked = await revokeDevice(office, tabletId)
      const after = await renew(tablet)

      expect(before.status).toBe(200)
      expect(revoked.status).toBe(200)
      expect(after.status).toBe(403)
      expect(await codeOf(after)).toBe('auth.device_revoked')
    })

    it('still answers a token nobody was given `auth.invalid_token` after a revocation', async () => {
      const facility = await newFacility()
      const office = await signIn(facility.siteId, facility.admin)
      const tabletId = randomUUID()
      const tablet = await signIn(facility.siteId, facility.admin, tabletId)
      const revoked = await revokeDevice(office, tabletId)

      const stranger = await renew({
        deviceToken: 'not-a-token-anyone-was-given',
        personSession: tablet.personSession,
      })

      expect(revoked.status).toBe(200)
      expect(stranger.status).toBe(401)
      expect(await codeOf(stranger)).toBe('auth.invalid_token')
    })
  })

  /**
   * Each workstation gets a station number for its receipt series, stable across its
   * sign-ins and never handed to another workstation — not even to the same device id after a
   * revocation, or the old and the new series would overlap.
   */
  describe('station numbers (CAI-03)', () => {
    it('numbers a workstation at its first sign-in and keeps the number at the next', async () => {
      const facility = await newFacility()
      const deskId = randomUUID()

      const first = await signIn(facility.siteId, facility.admin, deskId)
      const second = await signIn(facility.siteId, facility.admin, deskId)

      expect(first.stationNo).toBeGreaterThan(0)
      expect(second.stationNo).toBe(first.stationNo)
    })

    it('gives two workstations of a facility different numbers', async () => {
      const facility = await newFacility()

      const desk = await signIn(facility.siteId, facility.admin)
      const till = await signIn(facility.siteId, facility.admin)

      expect(till.stationNo).not.toBe(desk.stationNo)
    })

    it('never reuses a number, not even for the same device id signing in after a revocation', async () => {
      const facility = await newFacility()
      const deskId = randomUUID()
      const desk = await signIn(facility.siteId, facility.admin, deskId)
      const till = await signIn(facility.siteId, facility.admin)
      const revoked = await revokeDevice(till, deskId)

      const again = await signIn(facility.siteId, facility.admin, deskId)

      expect(revoked.status).toBe(200)
      expect([desk.stationNo, till.stationNo]).not.toContain(again.stationNo)
    })
  })
})
