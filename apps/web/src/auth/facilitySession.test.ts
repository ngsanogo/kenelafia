// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { problemType } from '@kenelafia/api-contract'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { clearAllSyncTokens, loadSyncToken } from '@/sync/config'
import { loginWithFacility } from './facilitySession'
import { authenticate } from './session'
import { isDeactivatedHere, rememberDeactivated } from './deactivation'
import { attestedRole } from './attestedRole'
import { fakeKeyVaultServer } from '@/test/fakeKeyVaultServer'

let counter = 0
let dbName: string
let rt: AppRuntime
/** Bodies POSTed to /facility/login, in order — so a test can assert what the client sent. */
let loginBodies: Array<Record<string, unknown>>
/** The server's facility key vault: empty until the first sign-in publishes the key. */
let keyVault: ReturnType<typeof fakeKeyVaultServer>

function fetchPath(url: string | URL | Request): string {
  if (typeof url === 'string') return url
  if (url instanceof URL) return url.href
  return url.url
}

const remoteBody = {
  user: {
    userId: '862a5a1b-b628-443d-954f-842c6f385ac4',
    name: 'Dr Admin SI Cabinet',
    username: 'admin-cdb',
    role: 'ItAdmin',
  },
  site: {
    siteId: '8123c411-6b30-436f-b2de-40ab8e81d232',
    name: 'Cabinet Solo Démo',
    codePrefix: 'CDB',
    verified: true,
    security: { recoveryKeyEnabled: false, mfaNewDeviceEnabled: false },
    config: {},
  },
  deviceToken: 'test-device-token',
  personSession: 'test-person-session-jwt',
  personSessionExpiresAt: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
  deviceEnrolled: true,
  stationNo: 3,
  serverTime: new Date().toISOString(),
}

beforeEach(async () => {
  dbName = `test-facility-session-${counter++}`
  rt = await createRuntime(dbName)
  loginBodies = []
  keyVault = fakeKeyVaultServer()
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const path = fetchPath(url)
      const vault = keyVault.respond(path, init)
      if (vault) return vault
      if (path.endsWith('/api/v1/health')) {
        return new Response(JSON.stringify({ status: 'ok', db: 'up' }), { status: 200 })
      }
      if (path.endsWith('/api/v1/facility/login')) {
        loginBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
        return new Response(JSON.stringify(remoteBody), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('not found', { status: 404 })
    }),
  )
})

afterEach(async () => {
  vi.unstubAllGlobals()
  clearAllSyncTokens()
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('loginWithFacility (platform provisioning)', () => {
  it('bootstraps local workstation after successful server login', async () => {
    const result = await loginWithFacility(rt, null, {
      username: 'admin-cdb',
      password: 'DemoClinic2024!',
    })
    expect(result.site.siteId).toBe(remoteBody.site.siteId)
    expect(result.auth.session.user.username).toBe('admin-cdb')
    expect(result.auth.session.user.role).toBe('ItAdmin')
    // The number the server gave this workstation is kept for its receipt series.
    expect(rt.device.stationNo).toBe(3)
    expect(
      ((await rt.db.singletons.get('device')) as { stationNo?: number } | undefined)?.stationNo,
    ).toBe(3)
    expect(loginBodies[0]?.installationKey).toBeUndefined()
    // The server's statement of the role is kept: it caps whatever a later pull writes.
    expect(attestedRole(remoteBody.site.siteId, remoteBody.user.userId)).toBe('ItAdmin')
  })

  it('refuses a role this build does not know, before storing a token or a local account', async () => {
    remoteBody.user.role = 'ChiefOfEverything'
    try {
      await expect(
        loginWithFacility(rt, null, { username: 'admin-cdb', password: 'DemoClinic2024!' }),
      ).rejects.toMatchObject({ name: 'FacilityLoginError', code: 'local_login_failed' })
      expect(loadSyncToken(remoteBody.site.siteId)).toBeNull()
      expect(await rt.repos.users.listActive()).toEqual([])
    } finally {
      remoteBody.user.role = 'ItAdmin'
    }
  })

  /**
   * Pins: an enrolled workstation can log in without the installation key after a browser restart
   * (`clearAllSyncTokens()` simulates it) — the retried request must go out with no key.
   */
  it('logs an enrolled workstation back in after a browser restart, with no installation key', async () => {
    const first = await loginWithFacility(rt, null, {
      username: 'admin-cdb',
      password: 'DemoClinic2024!',
    })
    expect(loginBodies[0]?.installationKey).toBeUndefined()

    clearAllSyncTokens()

    const again = await loginWithFacility(rt, first.site, {
      username: 'admin-cdb',
      password: 'DemoClinic2024!',
    })
    expect(again.auth.session.user.username).toBe('admin-cdb')
    expect(loginBodies).toHaveLength(2)
    expect(loginBodies[1]?.installationKey).toBeUndefined()
    expect(loginBodies[1]?.siteId).toBe(remoteBody.site.siteId)
  })

  /**
   * A brand-new browser has no local site. Identifier + password still go to the server: the
   * username names the facility. Refusing locally would dead-end a first visit to a hosted URL.
   */
  it('sends identifier and password when this browser knows no site yet', async () => {
    const result = await loginWithFacility(rt, null, {
      username: 'admin-cdb',
      password: 'DemoClinic2024!',
    })
    expect(result.site.siteId).toBe(remoteBody.site.siteId)
    expect(loginBodies).toHaveLength(1)
    expect(loginBodies[0]?.siteId).toBeUndefined()
    expect(loginBodies[0]?.installationKey).toBeUndefined()
    expect(loginBodies[0]?.username).toBe('admin-cdb')
  })

  it('surfaces server errors as FacilityLoginError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string | URL | Request) => {
        const path = fetchPath(url)
        if (path.endsWith('/api/v1/health')) {
          return new Response(JSON.stringify({ status: 'ok', db: 'up' }), { status: 200 })
        }
        // The real RFC 9457 body the server sends, not a hand-rolled shape: a
        // stub that lies about the wire is a test that proves nothing.
        return new Response(
          JSON.stringify({
            type: problemType('auth.invalid_credentials'),
            title: 'Authentication failed',
            status: 401,
            code: 'auth.invalid_credentials',
            trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
          }),
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        )
      }),
    )
    await expect(
      loginWithFacility(rt, null, {
        username: 'admin-cdb',
        password: 'wrong',
      }),
    ).rejects.toMatchObject({ code: 'auth.invalid_credentials' })
  })

  /**
   * The health answer is cached for a few seconds on the server: at the start of an outage it still
   * says "up" while the sign-in finds no database. That is being offline, with the same refusals.
   */
  describe('when the server loses its database after answering that it is healthy', () => {
    async function signedInThenDatabaseLost() {
      const first = await loginWithFacility(rt, null, {
        username: 'admin-cdb',
        password: 'DemoClinic2024!',
      })
      clearAllSyncTokens()
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string | URL | Request) =>
          fetchPath(url).endsWith('/api/v1/health')
            ? new Response(JSON.stringify({ status: 'ok', db: 'up' }), { status: 200 })
            : new Response(
                JSON.stringify({
                  type: problemType('database.unavailable'),
                  title: 'Database unavailable',
                  status: 503,
                  code: 'database.unavailable',
                  trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
                }),
                { status: 503, headers: { 'Content-Type': 'application/problem+json' } },
              ),
        ),
      )
      return first
    }

    it('opens the workstation to someone it already knows', async () => {
      const first = await signedInThenDatabaseLost()
      const again = await loginWithFacility(rt, first.site, {
        username: 'admin-cdb',
        password: 'DemoClinic2024!',
      })
      expect(again.auth.session.user.username).toBe('admin-cdb')
    })

    it('still refuses a wrong password, and someone past their last day', async () => {
      const first = await signedInThenDatabaseLost()
      await expect(
        loginWithFacility(rt, first.site, { username: 'admin-cdb', password: 'wrong' }),
      ).rejects.toMatchObject({ code: 'server_offline' })

      await rt.db.users.update(remoteBody.user.userId, { accessEndsOn: '2020-01-01' })
      await expect(
        loginWithFacility(rt, first.site, { username: 'admin-cdb', password: 'DemoClinic2024!' }),
      ).rejects.toMatchObject({ code: 'auth.user_access_ended' })
    })
  })

  /** Pins: past the last day this workstation knows, it refuses alone; online, the server decides. */
  describe('a member past their last day', () => {
    async function signedInThenEnded() {
      const first = await loginWithFacility(rt, null, {
        username: 'admin-cdb',
        password: 'DemoClinic2024!',
      })
      await rt.db.users.update(remoteBody.user.userId, { accessEndsOn: '2020-01-01' })
      return first
    }

    it('is refused offline with the reason, not as a wrong password', async () => {
      const first = await signedInThenEnded()
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
      )
      await expect(
        loginWithFacility(rt, first.site, { username: 'admin-cdb', password: 'DemoClinic2024!' }),
      ).rejects.toMatchObject({ code: 'auth.user_access_ended' })
    })

    it('skips the local shortcut and lets the server answer: a day moved elsewhere lets them in', async () => {
      const first = await signedInThenEnded()
      const before = loginBodies.length
      const again = await loginWithFacility(rt, first.site, {
        username: 'admin-cdb',
        password: 'DemoClinic2024!',
      })
      expect(again.auth.session.user.username).toBe('admin-cdb')
      // The server was asked, though this workstation holds a token and a person session.
      expect(loginBodies.length).toBe(before + 1)
    })
  })

  /** Pins: an idle refusal offline names its reason, and online the server decides (ADR 0004). */
  describe('a physician who has not used this workstation for longer than the facility allows', () => {
    const physician = {
      ...remoteBody,
      user: { ...remoteBody.user, role: 'Physician' },
      site: {
        ...remoteBody.site,
        security: { ...remoteBody.site.security, inactiveAccountDays: 30 },
      },
    }

    /** The server as this test needs it: reachable or not, and what it answers to a sign-in. */
    function server(answer: Response | 'down'): void {
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string | URL | Request, init?: RequestInit) => {
          if (answer === 'down') return Promise.reject(new TypeError('fetch failed'))
          const path = fetchPath(url)
          const vault = keyVault.respond(path, init)
          if (vault) return vault
          if (path.endsWith('/api/v1/health')) {
            return new Response(JSON.stringify({ status: 'ok', db: 'up' }), { status: 200 })
          }
          return path.endsWith('/api/v1/facility/login')
            ? answer.clone()
            : new Response('not found', { status: 404 })
        }),
      )
    }

    const admitted = () =>
      new Response(JSON.stringify(physician), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    const refusedAsIdle = () =>
      new Response(
        JSON.stringify({
          type: problemType('auth.account_inactive'),
          title: 'Account closed for inactivity',
          status: 403,
          code: 'auth.account_inactive',
          trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
        }),
        { status: 403, headers: { 'Content-Type': 'application/problem+json' } },
      )

    function signIn(site: Parameters<typeof loginWithFacility>[1]) {
      return loginWithFacility(rt, site, { username: 'admin-cdb', password: 'DemoClinic2024!' })
    }

    async function lastUsedHere(daysAgo: number): Promise<void> {
      await rt.db.users.update(physician.user.userId, {
        lastSuccessfulLoginAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
      })
    }

    afterEach(() => localStorage.clear())

    it('is refused offline with the reason, not as a wrong password', async () => {
      server(admitted())
      const first = await signIn(null)
      await lastUsedHere(31)
      clearAllSyncTokens()
      server('down')

      await expect(signIn(first.site)).rejects.toMatchObject({ code: 'auth.account_inactive' })
    })

    it('opens once the server admits them: they may work on another workstation', async () => {
      server(admitted())
      const first = await signIn(null)
      await lastUsedHere(31)

      const again = await signIn(first.site)

      expect(again.auth.session.user.id).toBe(physician.user.userId)
    })

    it('a refusal the server gave at sign-in still holds once the network is unplugged', async () => {
      server(admitted())
      const first = await signIn(null)
      clearAllSyncTokens()
      server(refusedAsIdle())
      const online = await signIn(first.site).catch((err: unknown) => err)
      server('down')

      expect(online).toMatchObject({ code: 'auth.account_inactive' })
      // Used here today: only the server's answer, remembered, keeps this door closed.
      await expect(signIn(first.site)).rejects.toMatchObject({ code: 'auth.user_deactivated' })
      expect(await authenticate(rt, first.site, 'admin-cdb', 'DemoClinic2024!')).toBeNull()
    })
  })

  /** Pins: a member deactivated here is refused locally while offline, and forgotten on reactivation. */
  describe('a member the server reported deactivated', () => {
    function serverDown(): void {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
      )
    }

    it('is refused offline with the reason, and every local door refuses the password', async () => {
      const first = await loginWithFacility(rt, null, {
        username: 'admin-cdb',
        password: 'DemoClinic2024!',
      })
      rememberDeactivated(first.site.siteId, remoteBody.user.userId)
      clearAllSyncTokens()
      serverDown()

      await expect(
        loginWithFacility(rt, first.site, { username: 'admin-cdb', password: 'DemoClinic2024!' }),
      ).rejects.toMatchObject({ code: 'auth.user_deactivated' })
      // The unlock prompt and the remembered-session shortcut go through `authenticate` too.
      expect(await authenticate(rt, first.site, 'admin-cdb', 'DemoClinic2024!')).toBeNull()
    })

    it('forgets it once the server accepts the person again (a reactivation)', async () => {
      const first = await loginWithFacility(rt, null, {
        username: 'admin-cdb',
        password: 'DemoClinic2024!',
      })
      rememberDeactivated(first.site.siteId, remoteBody.user.userId)
      clearAllSyncTokens()

      const again = await loginWithFacility(rt, first.site, {
        username: 'admin-cdb',
        password: 'DemoClinic2024!',
      })
      expect(again.auth.session.user.username).toBe('admin-cdb')
      expect(isDeactivatedHere(first.site.siteId, remoteBody.user.userId)).toBe(false)
    })
  })
})
