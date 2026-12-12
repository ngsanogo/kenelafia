/** Platform login, site provisioning, modules, verification, and installation-key enrol. */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreateSiteResponse, PlatformLoginResponse, SiteSummary } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { enrollRateLimiter, loginRateLimiter } from '../runtime/rateLimit.js'
import { openTestPool, TEST_ENROLL_SECRET } from '../sync/testHelpers.js'
import { createSite } from './service.js'

const OPERATOR = { username: 'platform', password: 'test-platform-pass-min16' }

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

// Process-wide rate budgets — reset so earlier tests do not starve later ones.
beforeEach(() => {
  loginRateLimiter.reset()
  enrollRateLimiter.reset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

async function login(password: string): Promise<Response> {
  return createApp(pool).request('/api/v1/platform/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: OPERATOR.username, password }),
  })
}

async function signIn(): Promise<string> {
  const res = await login(OPERATOR.password)
  expect(res.status).toBe(200)
  return ((await res.json()) as PlatformLoginResponse).token
}

async function platform(token: string, method: string, path: string, body?: unknown): Promise<Response> {
  return createApp(pool).request(`/api/v1/platform${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

/** Bootstrap usernames are unique across every site — default a fresh one. */
function siteRequest(username = `admintest-${randomUUID().slice(0, 8)}`) {
  return {
    name: 'CSCOM Platform Test',
    codePrefix: 'CPT',
    timeZone: 'Africa/Bamako',
    bootstrapAdmin: {
      name: 'Admin Test',
      username,
      password: 'AdminTest2026!',
      role: 'ItAdmin',
    },
  }
}

async function provisionSite(token: string, username?: string): Promise<CreateSiteResponse> {
  const res = await platform(token, 'POST', '/sites', siteRequest(username))
  expect(res.status).toBe(201)
  return (await res.json()) as CreateSiteResponse
}

async function storeReadyVerificationDocument(siteId: string): Promise<void> {
  const operator = await pool.query<{ id: string }>(
    `SELECT id FROM platform_operators WHERE username = $1`,
    [OPERATOR.username],
  )
  const docId = randomUUID()
  await withTenant(pool, siteId, (client) =>
    client.query(
      `INSERT INTO site_verification_documents
         (id, site_id, kind, file_name, content_type, size_bytes, sha256, object_key, status,
          uploaded_by_operator_id, ready_at)
       VALUES ($1, $2, 'practice_authorization', 'autorisation.pdf', 'application/pdf', 100,
               $3, $4, 'ready', $5, now())`,
      [
        docId,
        siteId,
        'a'.repeat(64),
        `${siteId}/verification/${docId}/sha256-${'a'.repeat(64)}`,
        operator.rows[0].id,
      ],
    ),
  )
}

async function auditActions(siteId: string): Promise<string[]> {
  const { rows } = await pool.query<{ action: string }>(
    'SELECT action FROM platform_audit_log WHERE site_id = $1 ORDER BY action',
    [siteId],
  )
  return rows.map((r) => r.action)
}

async function siteCount(): Promise<number> {
  const { rows } = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM sites')
  return Number(rows[0].n)
}

async function enroll(site: SiteSummary, headers: Record<string, string>): Promise<Response> {
  return createApp(pool).request('/api/v1/enroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      siteId: site.siteId,
      siteName: site.name,
      codePrefix: site.codePrefix,
      deviceId: randomUUID(),
      deviceLabel: 'Test device',
    }),
  })
}

describe('platform operator session', () => {
  it('refuses platform login with a wrong password', async () => {
    const res = await login('wrong-password-here')

    expect(res.status).toBe(401)
  })

  it('logout invalidates the platform session immediately (m-4)', async () => {
    const token = await signIn()
    const before = await platform(token, 'GET', '/sites')

    const out = await platform(token, 'POST', '/logout')

    const after = await platform(token, 'GET', '/sites')
    expect(before.status).toBe(200)
    expect(out.status).toBe(200)
    expect(after.status).toBe(401)
  })
})

describe('platform provisioning API', () => {
  it('creates an unverified site as a consultation practice, with its bootstrap admin and installation key, and journals it', async () => {
    const token = await signIn()
    const request = siteRequest()

    const res = await platform(token, 'POST', '/sites', request)

    expect(res.status).toBe(201)
    const body = (await res.json()) as CreateSiteResponse
    expect(body.bootstrapAdmin.username).toBe(request.bootstrapAdmin.username)
    expect(body.installationKey.length).toBeGreaterThan(20)
    expect(body.site).toMatchObject({
      verified: false,
      entitlements: ['agenda', 'billing', 'portal', 'prescription', 'record', 'reports'],
    })
    expect(await auditActions(body.site.siteId)).toEqual(['site.create'])
  })

  it('creates a facility with the modules the operator ticked, and only those', async () => {
    const token = await signIn()

    const res = await platform(token, 'POST', '/sites', {
      ...siteRequest(),
      moduleFlags: { agenda: true, portal: true },
    })

    expect(res.status).toBe(201)
    const { site } = (await res.json()) as CreateSiteResponse
    expect(site.entitlements).toEqual(['agenda', 'portal'])
    const stored = await pool.query<{ config: Record<string, unknown> }>(
      `SELECT config FROM sites WHERE id = $1`,
      [site.siteId],
    )
    expect(stored.rows[0].config).toMatchObject({
      moduleEntitlements: 'explicit',
      moduleFlags: { agenda: true, portal: true },
    })
  })

  it('creates a facility in the currency chosen, francs when none is, and refuses a code that is none', async () => {
    const token = await signIn()
    const storedCurrency = async (siteId: string) => {
      const { rows } = await pool.query<{ currency: string }>(
        `SELECT config->>'currency' AS currency FROM sites WHERE id = $1`,
        [siteId],
      )
      return rows[0].currency
    }

    const inEuros = await platform(token, 'POST', '/sites', { ...siteRequest(), currency: 'EUR' })
    const byDefault = await provisionSite(token)
    const refused = await platform(token, 'POST', '/sites', { ...siteRequest(), currency: 'euro' })

    expect(inEuros.status).toBe(201)
    const { site } = (await inEuros.json()) as CreateSiteResponse
    expect(await storedCurrency(site.siteId)).toBe('EUR')
    expect(await storedCurrency(byDefault.site.siteId)).toBe('XOF')
    expect(refused.status).toBe(400)
  })

  it('refuses to leave a facility with no module', async () => {
    const token = await signIn()
    const { site } = await provisionSite(token)

    const created = await platform(token, 'POST', '/sites', { ...siteRequest(), moduleFlags: {} })
    const emptied = await platform(token, 'PUT', `/sites/${site.siteId}/modules`, { moduleFlags: {} })

    expect(created.status).toBe(400)
    expect(emptied.status).toBe(400)
  })

  it('shows a facility that never had a set as the consultation practice it runs, with its options', async () => {
    const token = await signIn()
    const siteId = `self-${randomUUID().slice(0, 8)}`
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, config)
       VALUES ($1, 'Cabinet Seul', 'CSL', 'active', '{"moduleFlags":{"pharmacy":true}}')`,
      [siteId],
    )

    const listed = (await (await platform(token, 'GET', '/sites')).json()) as {
      sites: { siteId: string; entitlements: string[] }[]
    }
    await pool.query('DELETE FROM sites WHERE id = $1', [siteId])

    expect(listed.sites.find((s) => s.siteId === siteId)?.entitlements).toEqual([
      'agenda',
      'billing',
      'pharmacy',
      'portal',
      'prescription',
      'record',
      'reports',
    ])
  })

  it('entitles the optional modules the operator turns on', async () => {
    const token = await signIn()
    const { site } = await provisionSite(token)

    const res = await platform(token, 'PUT', `/sites/${site.siteId}/modules`, {
      moduleFlags: { record: true, pharmacy: true, analytics: true },
    })

    expect(res.status).toBe(200)
    const entitled = (await res.json()) as { site: { entitlements: string[] } }
    expect(entitled.site.entitlements.sort()).toEqual(['analytics', 'pharmacy', 'record'])
    const config = await pool.query<{ config: { moduleFlags?: Record<string, boolean> } }>(
      `SELECT config FROM sites WHERE id = $1`,
      [site.siteId],
    )
    expect(config.rows[0].config.moduleFlags).toMatchObject({ pharmacy: true, analytics: true })
  })

  it('refuses to verify a site that has no ready verification document (ETB-02)', async () => {
    const token = await signIn()
    const { site } = await provisionSite(token)

    const res = await platform(token, 'POST', `/sites/${site.siteId}/verify`)

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'site.verification_documents_required' })
    const stored = await pool.query('SELECT 1 FROM sites WHERE id = $1 AND verified_at IS NULL', [
      site.siteId,
    ])
    expect(stored.rowCount).toBe(1)
  })

  it('verifies a site once a verification document is ready, and journals the verification', async () => {
    const token = await signIn()
    const { site } = await provisionSite(token)
    await storeReadyVerificationDocument(site.siteId)

    const res = await platform(token, 'POST', `/sites/${site.siteId}/verify`)

    expect(res.status).toBe(200)
    expect(((await res.json()) as { site: SiteSummary }).site).toMatchObject({
      verified: true,
      verificationDocumentsReady: 1,
    })
    expect(await auditActions(site.siteId)).toEqual(['site.create', 'site.verify'])
  })

  /**
   * Duplicate bootstrap username → `user.username_taken` (unique index), with the creating
   * transaction rolled back so no orphan `sites` row remains.
   */
  it('answers username_taken on a duplicate bootstrap admin, and leaves no orphan site', async () => {
    const token = await signIn()
    const taken = `admintest-${randomUUID().slice(0, 8)}`
    // Unique index is global across sites.
    await provisionSite(token, taken)
    const sitesBefore = await siteCount()

    const res = await platform(token, 'POST', '/sites', {
      name: 'CSCOM Duplicate Admin',
      codePrefix: 'CDA',
      timeZone: 'Africa/Bamako',
      bootstrapAdmin: {
        name: 'Admin Duplicate',
        username: taken,
        password: 'AdminDuplicate2026!',
        role: 'ItAdmin',
      },
    })

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'user.username_taken' })
    expect(await siteCount()).toBe(sitesBefore)
    const orphan = await pool.query('SELECT 1 FROM sites WHERE code_prefix = $1', ['CDA'])
    expect(orphan.rowCount).toBe(0)
  })

  it('rolls back site creation when the platform audit insert cannot land', async () => {
    const operator = await pool.query<{ id: string }>(
      'SELECT id FROM platform_operators WHERE username = $1',
      [OPERATOR.username],
    )
    const username = `auditfail-${randomUUID().slice(0, 8)}`

    const creating = createSite(
      pool,
      // provisioned_by has no FK; audit operator_id does — fake id forces rollback.
      operator.rows[0].id,
      {
        name: 'Audit Fail Site',
        codePrefix: 'AFS',
        timeZone: 'Africa/Bamako',
        bootstrapAdmin: { name: 'Admin Fail', username, password: 'AdminFail2026!', role: 'ItAdmin' },
      },
      { operatorId: randomUUID(), detail: { sabotage: true } },
    )

    await expect(creating).rejects.toThrow(/violates foreign key constraint/)
    const leftoverAdmin = await pool.query(
      'SELECT 1 FROM site_bootstrap_admins WHERE LOWER(username) = LOWER($1)',
      [username],
    )
    expect(leftoverAdmin.rowCount).toBe(0)
    const leftoverSite = await pool.query('SELECT 1 FROM sites WHERE name = $1', ['Audit Fail Site'])
    expect(leftoverSite.rowCount).toBe(0)
  })
})

describe('enrolling a workstation on a provisioned site', () => {
  it.each([
    ['no credential', {}],
    ['only the development enrollment secret', { 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET }],
  ])(
    'refuses a workstation presenting %s outside the development stack',
    async (_label, headers: Record<string, string>) => {
      const token = await signIn()
      const { site } = await provisionSite(token)
      vi.stubEnv('SYNC_EXPOSE_DEV_ENROLL_SECRET', 'false')

      const res = await enroll(site, headers)

      expect(res.status).toBe(401)
      expect(await res.json()).toMatchObject({ code: 'enroll.missing_token' })
    },
  )

  it('enrolls a workstation presenting the installation key', async () => {
    const token = await signIn()
    const { site, installationKey } = await provisionSite(token)
    vi.stubEnv('SYNC_EXPOSE_DEV_ENROLL_SECRET', 'false')

    const res = await enroll(site, { 'X-Site-Enroll-Token': installationKey })

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ token: expect.any(String) })
  })
})
