import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import type {
  EntityKind,
  FlowCategory,
  PushChangesRequest,
  PushChangesResponse,
  WireChange,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { isEncryptedEnvelope } from '../crypto/payloadCrypto.js'
import { isLoginLocked, recordLoginFailure, recordLoginSuccess } from '../auth/loginLockout.js'
import { mintPersonSession } from '../auth/personSession.js'
import { enrollRateLimiter } from '../runtime/rateLimit.js'
import {
  accountUsername,
  bindDeviceToRole,
  openTestPool,
  seedFacilityAccount,
  seedSignedInSite,
  syncAuthHeaders,
  TEST_AUTHOR,
  TEST_ENROLL_SECRET,
  TEST_MAIN_USER,
} from './testHelpers.js'

/**
 * The sync API end to end on PostgreSQL: push paths, incremental pull, multi-tenant isolation,
 * enrollment validation, RBAC on every route family, login lockout, device token expiry, the park
 * gates (replication scope, poisoned HLC, append-only journals, consent) and replay after demotion.
 *
 * Extracted siblings: sync.audit / enroll / tombstone / erasure / health / pull / privileged.
 *
 * Every test seeds the facility it works in, so none reads what another one wrote.
 */
let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

// Every test enrolls its own workstations, and the enrollment limiter is per process (30 a minute
// from one address): each test starts with a full budget, as it would running alone.
beforeEach(() => {
  enrollRateLimiter.reset()
})

afterAll(async () => {
  await pool.end()
})

type Workstation = Awaited<ReturnType<typeof seedSignedInSite>>
type PulledEntity = { id: string } & Record<string, unknown>

/** A well-formed HLC at `millis` since the epoch: in the past, so the server finds it plausible. */
const hlcAt = (millis: number): string => `${String(millis).padStart(15, '0')}:00000:dev-a`
const EARLIER = hlcAt(1_750_000_000_000)
const LATER = hlcAt(1_750_000_060_000)

/** A change exactly as a workstation pushes it: the patch carries the entity envelope. */
function wireChange(
  at: Workstation,
  spec: {
    entityType: EntityKind
    category: FlowCategory
    fields: Record<string, unknown>
    entityId?: string
    authorId?: string
    hlc?: string
    /** `update` means version 2 on base 1. */
    op?: 'create' | 'update'
    changedFields?: string[]
  },
): WireChange {
  const entityId = spec.entityId ?? randomUUID()
  const hlc = spec.hlc ?? EARLIER
  const op = spec.op ?? 'create'
  const version = op === 'create' ? 1 : 2
  return {
    changeId: randomUUID(),
    entityType: spec.entityType,
    entityId,
    category: spec.category,
    op,
    version,
    baseVersion: op === 'create' ? null : 1,
    hlc,
    deviceId: at.deviceId,
    siteId: at.siteId,
    authorId: spec.authorId ?? TEST_AUTHOR,
    wallClock: '2026-07-05T12:00:00Z',
    changedFields: spec.changedFields ?? Object.keys(spec.fields),
    patch: {
      id: entityId,
      kind: spec.entityType,
      siteId: at.siteId,
      version,
      updatedAtHlc: hlc,
      deletedAt: null,
      del: 0,
      ...spec.fields,
    },
  }
}

/** The `User` record a person's first sign-in pushes for themself: it vouches for its own author. */
const userRecord = (at: Workstation, userId: string, role: string): WireChange =>
  wireChange(at, {
    entityType: 'User',
    category: 'system',
    entityId: userId,
    authorId: userId,
    changedFields: ['name', 'role'],
    // The name its account was given (`seedFacilityAccount`): a record repeats it, never renames.
    fields: { name: role, role, username: accountUsername(userId) },
  })

const patientRecord = (
  at: Workstation,
  names: { familyName: string; givenName?: string },
  hlc = EARLIER,
): WireChange => wireChange(at, { entityType: 'Patient', category: 'demographic', hlc, fields: names })

const consentRecord = (at: Workstation, hlc = EARLIER): WireChange =>
  wireChange(at, {
    entityType: 'Consent',
    category: 'clinical',
    hlc,
    fields: { patientId: randomUUID(), purpose: 'research', decision: 'permit' },
  })

/** An authenticated request from a signed-in workstation, as the PWA sends it. */
async function request(
  at: Workstation,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return createApp(pool).request(path, {
    method,
    headers: syncAuthHeaders(
      at.token,
      at.personSession,
      body === undefined ? {} : { 'Content-Type': 'application/json' },
    ),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const postPush = (at: Workstation, body: unknown): Promise<Response> =>
  request(at, 'POST', '/api/v1/sync/push', body)

/** Pushes a batch that reaches the change loop, where a refusal parks a change and is never a 4xx. */
async function pushChanges(at: Workstation, changes: WireChange[]): Promise<PushChangesResponse> {
  const res = await postPush(at, {
    siteId: at.siteId,
    deviceId: at.deviceId,
    changes,
  } satisfies PushChangesRequest)
  expect(res.status).toBe(200)
  return (await res.json()) as PushChangesResponse
}

/** Each change's verdict keyed by change id: what a workstation reads to clear or keep its outbox. */
function verdicts(out: PushChangesResponse): Record<string, { outcome: string; reason?: string }> {
  return Object.fromEntries(out.results.map(({ changeId, ...verdict }) => [changeId, verdict]))
}

const pull = (at: Workstation, kind: string, query = ''): Promise<Response> =>
  request(at, 'GET', `/api/v1/sync/entities/${kind}${query}`)

async function pulled(at: Workstation, kind: string, query = ''): Promise<PulledEntity[]> {
  const res = await pull(at, kind, query)
  expect(res.status).toBe(200)
  return ((await res.json()) as { entities: PulledEntity[] }).entities
}

/** The ids stored for a kind in a facility, read in the raw table, below every API. */
async function storedIds(siteId: string, entityType: EntityKind): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM entities WHERE site_id = $1 AND entity_type = $2 ORDER BY id',
    [siteId, entityType],
  )
  return rows.map((row) => row.id)
}

/** A facility's rows in a server table: what a refused request must leave unchanged. */
async function rowCount(
  table: 'entities' | 'sync_received',
  siteId: string,
): Promise<number | undefined> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${table} WHERE site_id = $1`,
    [siteId],
  )
  return rows[0]?.n
}

/**
 * A signed-in facility whose workstation has synced the `User` record of its author (TEST_AUTHOR),
 * as every workstation does on first sign-in. Until then, the author gate parks each change the
 * author signs as `unknown_author`.
 */
async function facilityWithAuthor(): Promise<Workstation> {
  const facility = await seedSignedInSite(pool)
  const author = userRecord(facility, TEST_AUTHOR, 'Physician')
  const out = await pushChanges(facility, [author])
  expect(out.acked).toEqual([author.changeId])
  return facility
}

/** Another workstation of the same facility, signed in by a fresh person holding `role`. */
async function signInAs(facility: Workstation, role: string): Promise<Workstation & { userId: string }> {
  const deviceId = randomUUID()
  const userId = randomUUID()
  const session = await bindDeviceToRole(pool, facility.siteId, deviceId, userId, role)
  return { siteId: facility.siteId, deviceId, userId, ...session }
}

async function enroll(body: unknown, headers: Record<string, string>): Promise<Response> {
  return createApp(pool).request('/api/v1/enroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

/** A workstation enrolled with the shared secret and nobody signed in on it: it has no role. */
async function enrollBareDevice(siteId: string): Promise<{ deviceId: string; token: string }> {
  const deviceId = randomUUID()
  const res = await enroll(
    { siteId, siteName: 'CSCOM Test', codePrefix: 'CSK', deviceId },
    { 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
  )
  expect(res.status).toBe(200)
  return { deviceId, token: ((await res.json()) as { token: string }).token }
}

describe('push', () => {
  it('a pushed patient is acknowledged and served back by the pull route', async () => {
    const facility = await facilityWithAuthor()
    const patient = patientRecord(facility, { familyName: 'Traoré', givenName: 'Aminata' })

    const out = await pushChanges(facility, [patient])
    const patients = await pulled(facility, 'Patient')

    expect(out.acked).toEqual([patient.changeId])
    expect(patients).toEqual([
      expect.objectContaining({ id: patient.entityId, familyName: 'Traoré', givenName: 'Aminata' }),
    ])
  })

  it('a batch pushed a second time is answered duplicate and acknowledged again (idempotent push)', async () => {
    const facility = await seedSignedInSite(pool)
    const author = userRecord(facility, TEST_AUTHOR, 'Physician')
    const patient = patientRecord(facility, { familyName: 'Traoré', givenName: 'Aminata' })
    await pushChanges(facility, [author, patient])

    const again = await pushChanges(facility, [author, patient])

    expect(verdicts(again)).toEqual({
      [author.changeId]: { outcome: 'duplicate' },
      [patient.changeId]: { outcome: 'duplicate' },
    })
    expect(again.acked).toEqual(expect.arrayContaining([author.changeId, patient.changeId]))
  })

  /**
   * AT REST — read the RAW column, not the API.
   *
   * Every API assertion decrypts on the way out, so they would all stay green even if `apply.ts`
   * stored the payload as-is — at-rest encryption deleted and every patient name landing in
   * cleartext in PostgreSQL. Only the stored bytes catch that.
   */
  it('a pushed patient is stored encrypted: neither name is readable in the database column', async () => {
    const facility = await facilityWithAuthor()
    const patient = patientRecord(facility, { familyName: 'Traoré', givenName: 'Aminata' })

    await pushChanges(facility, [patient])
    const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM entities WHERE site_id = $1 AND entity_type = $2 AND id = $3',
      [facility.siteId, 'Patient', patient.entityId],
    )

    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows[0]?.payload)).not.toContain('Traoré')
    expect(JSON.stringify(rows[0]?.payload)).not.toContain('Aminata')
    expect(isEncryptedEnvelope(rows[0]?.payload)).toBe(true)
  })

  // A push whose body contradicts the authenticated token is refused before any change is examined
  // (apply.ts), via a typed `PushPreconditionError`; these cases pin the two problem codes so the
  // mapping cannot regress to a 500. `changes: []` is a valid batch, so nothing but the precondition
  // can fire.
  it('a push whose body names another facility than the token is refused with sync.site_mismatch', async () => {
    const facility = await seedSignedInSite(pool)

    const res = await postPush(facility, {
      siteId: `${facility.siteId}-impostor`,
      deviceId: facility.deviceId,
      changes: [],
    })

    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'sync.site_mismatch' })
  })

  it('a push whose body names another workstation than the token is refused with sync.device_mismatch', async () => {
    const facility = await seedSignedInSite(pool)

    const res = await postPush(facility, {
      siteId: facility.siteId,
      deviceId: randomUUID(),
      changes: [],
    })

    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'sync.device_mismatch' })
  })

  it("a batch listing a patient before its author's User bootstrap applies both", async () => {
    const facility = await seedSignedInSite(pool)
    const authorId = randomUUID()
    await seedFacilityAccount(pool, facility.siteId, authorId, 'Physician')
    const author = userRecord(facility, authorId, 'Physician')
    const patient = wireChange(facility, {
      entityType: 'Patient',
      category: 'demographic',
      authorId,
      hlc: LATER,
      fields: { familyName: 'Coulibaly', givenName: 'Mariam' },
    })

    const out = await pushChanges(facility, [patient, author])
    const patients = await pulled(facility, 'Patient')

    expect(verdicts(out)).toEqual({
      [author.changeId]: { outcome: 'applied' },
      [patient.changeId]: { outcome: 'applied' },
    })
    expect(out.acked).toEqual(expect.arrayContaining([author.changeId, patient.changeId]))
    expect(patients).toEqual([
      expect.objectContaining({ id: patient.entityId, familyName: 'Coulibaly' }),
    ])
  })

  // Validation at the network boundary: a malformed input is rejected with 400 BEFORE any
  // database access — never iterated nor written.
  it('a malformed push is refused with 400 validation.failed and writes nothing', async () => {
    const facility = await facilityWithAuthor()
    const entitiesBefore = await rowCount('entities', facility.siteId)
    const receivedBefore = await rowCount('sync_received', facility.siteId)

    // A correct envelope around an incomplete change (entityType, op… missing).
    const res = await postPush(facility, {
      siteId: facility.siteId,
      deviceId: facility.deviceId,
      changes: [{ changeId: 'incomplete' }],
    })

    expect(res.status).toBe(400)
    expect(((await res.json()) as { code: string }).code).toBe('validation.failed')
    expect(await rowCount('entities', facility.siteId)).toBe(entitiesBefore)
    expect(await rowCount('sync_received', facility.siteId)).toBe(receivedBefore)
  })
})

describe('incremental pull', () => {
  it('a pull since an HLC serves only the entities changed after it', async () => {
    const facility = await facilityWithAuthor()
    const older = patientRecord(facility, { familyName: 'Ancien' }, EARLIER)
    const newer = patientRecord(facility, { familyName: 'Recent' }, LATER)
    await pushChanges(facility, [older, newer])

    const patients = await pulled(facility, 'Patient', `?sinceHlc=${encodeURIComponent(EARLIER)}`)

    expect(patients).toEqual([expect.objectContaining({ id: newer.entityId, familyName: 'Recent' })])
  })
})

// Multi-tenant isolation ENFORCED BY THE DATABASE (row-level security, 001_schema.sql).
// These fail if RLS is bypassed (superuser role, forgotten FORCE, broken SET LOCAL ROLE…), so the
// isolation does not depend on vigilance.
describe('multi-tenant isolation', () => {
  /** Every entity row the tenant can see, by a query that forgets `WHERE site_id` on purpose. */
  const nakedCount = (tenant: string) =>
    withTenant(pool, tenant, async (client) => {
      const { rows } = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM entities')
      return rows[0]?.n
    })

  it("a facility's pull serves its own patients and never another facility's", async () => {
    const facilityA = await facilityWithAuthor()
    const facilityB = await facilityWithAuthor()
    await pushChanges(facilityA, [patientRecord(facilityA, { familyName: 'VisibleA' })])
    await pushChanges(facilityB, [
      patientRecord(facilityB, { familyName: 'SecretB', givenName: 'Bébé' }),
    ])

    const seenByA = await pulled(facilityA, 'Patient')
    const seenByB = await pulled(facilityB, 'Patient')

    expect(seenByA).toEqual([expect.objectContaining({ familyName: 'VisibleA' })])
    expect(seenByB).toEqual([expect.objectContaining({ familyName: 'SecretB' })])
  })

  it('under the application role, an unknown tenant counts no entity even with no site filter', async () => {
    const facility = await facilityWithAuthor()
    await pushChanges(facility, [patientRecord(facility, { familyName: 'Traoré' })])

    const asUnknownTenant = await nakedCount(`no-such-tenant-${randomUUID()}`)
    const asTheFacility = await nakedCount(facility.siteId)

    expect(asUnknownTenant).toBe(0)
    // Its author's User record and its patient: the table is not empty, the policy hides it.
    expect(asTheFacility).toBe(2)
  })
})

describe('enrollment', () => {
  it('an enrollment without the enrollment secret is refused (401) and registers nothing', async () => {
    const siteId = `orphan-${randomUUID()}`
    const deviceId = randomUUID()

    const res = await enroll({ siteId, siteName: 'Orphelin', codePrefix: 'ORP', deviceId }, {})
    const devices = await pool.query('SELECT 1 FROM devices WHERE id = $1', [deviceId])
    const sites = await pool.query('SELECT 1 FROM sites WHERE id = $1', [siteId])

    expect(res.status).toBe(401)
    expect(((await res.json()) as { code: string }).code).toMatch(/^auth\.|^enroll\./)
    expect(devices.rowCount).toBe(0)
    expect(sites.rowCount).toBe(0)
  })

  it('a malformed enrollment is refused (400 validation.failed) and creates no facility', async () => {
    const sitesBefore = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM sites')

    // siteId, codePrefix and deviceId missing.
    const res = await enroll(
      { siteName: 'Sans identifiants' },
      { 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
    )
    const sitesAfter = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM sites')

    expect(res.status).toBe(400)
    expect(((await res.json()) as { code: string }).code).toBe('validation.failed')
    expect(sitesAfter.rows[0]?.n).toBe(sitesBefore.rows[0]?.n)
  })
})

/**
 * SERVER-SIDE RBAC on reads: the pull route is directly callable, so the browser's gate is not a
 * gate. These fail if the route ever again serves PHI to a role that must not see it.
 */
describe('RBAC on the pull route', () => {
  // Refused loudly, never a silent empty list the client would cache as "that is all there is".
  it.each(['Patient', 'Encounter', 'Observation', 'Prescription'])(
    'a DataEngineer pulling %s is refused (403 auth.role_required): it reads no identifying or clinical data',
    async (kind) => {
      const dataEngineer = await signInAs(await seedSignedInSite(pool), 'DataEngineer')

      const res = await pull(dataEngineer, kind)

      expect(res.status).toBe(403)
      expect(((await res.json()) as { code: string }).code).toBe('auth.role_required')
    },
  )

  // Function-critical, non-PHI kinds: profiles for display, RBAC configuration, form templates.
  it.each(['User', 'UserPolicy', 'FormDefinition'])(
    'a DataEngineer still pulls %s, a non-identifying kind it needs to work',
    async (kind) => {
      const dataEngineer = await signInAs(await seedSignedInSite(pool), 'DataEngineer')

      const res = await pull(dataEngineer, kind)

      expect(res.status).toBe(200)
    },
  )

  it('a Physician on another workstation reads the patients the facility pushed', async () => {
    const facility = await facilityWithAuthor()
    const patient = patientRecord(facility, { familyName: 'Traoré' })
    await pushChanges(facility, [patient])
    const physician = await signInAs(facility, 'Physician')

    const patients = await pulled(physician, 'Patient')

    expect(patients).toEqual([expect.objectContaining({ id: patient.entityId })])
  })

  // A role-less device has no user a person session could be bound to (`devices.user_id` is null).
  // The pull stops at the person scope, before RBAC, for every kind — including non-PHI ones that
  // must not bypass the person-session gate either. RBAC's own null-role refusal stays pinned where
  // it lives (api-contract `rbac.test.ts`).
  it.each(['Patient', 'User'])(
    'a role-less provisioning device pulling %s is refused (401): it cannot hold a person session',
    async (kind) => {
      const facility = await seedSignedInSite(pool)
      const bare = await enrollBareDevice(facility.siteId)

      const res = await createApp(pool).request(`/api/v1/sync/entities/${kind}`, {
        headers: { Authorization: `Bearer ${bare.token}` },
      })

      expect(res.status).toBe(401)
      expect(((await res.json()) as { code: string }).code).toBe('auth.person_session_required')
    },
  )

  it('a role-less device presenting a person session for a user nobody signed in there is refused (403)', async () => {
    const facility = await seedSignedInSite(pool)
    const bare = await enrollBareDevice(facility.siteId)
    const borrowed = await mintPersonSession({
      userId: TEST_MAIN_USER,
      siteId: facility.siteId,
      deviceId: bare.deviceId,
    })

    const res = await createApp(pool).request('/api/v1/sync/entities/User', {
      headers: syncAuthHeaders(bare.token, borrowed.token),
    })

    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('auth.person_device_mismatch')
  })
})

describe('RBAC on administration routes', () => {
  it.each([
    { route: 'the workstation list', method: 'GET', path: '/api/v1/facility/devices', body: undefined },
    {
      route: 'a new installation key',
      method: 'POST',
      path: '/api/v1/facility/regenerate-installation-key',
      body: undefined,
    },
    {
      route: 'a change of the security settings',
      method: 'PATCH',
      path: '/api/v1/facility/security',
      body: { mfaNewDeviceEnabled: true },
    },
  ])('a Physician is refused $route (403 auth.role_required)', async ({ method, path, body }) => {
    const physician = await seedSignedInSite(pool)

    const res = await request(physician, method, path, body)

    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('auth.role_required')
  })

  it("an ItAdmin lists the facility's workstations", async () => {
    const facility = await seedSignedInSite(pool)
    const admin = await signInAs(facility, 'ItAdmin')

    const res = await request(admin, 'GET', '/api/v1/facility/devices')

    expect(res.status).toBe(200)
    expect(((await res.json()) as { devices: { deviceId: string }[] }).devices).toEqual(
      expect.arrayContaining([expect.objectContaining({ deviceId: facility.deviceId })]),
    )
  })

  it('a Physician is refused the review queue (403): it needs admin:sync, not a clinical role', async () => {
    const physician = await seedSignedInSite(pool)

    const res = await request(physician, 'GET', '/api/v1/sync/review')

    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('auth.role_required')
  })

  it('an ItAdmin reads the review queue', async () => {
    const admin = await signInAs(await seedSignedInSite(pool), 'ItAdmin')

    const res = await request(admin, 'GET', '/api/v1/sync/review')

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ items: expect.any(Array) })
  })
})

describe('RBAC on attachment content', () => {
  // Refused before anything else, storage state included: authentication alone is not enough.
  it.each([
    { action: 'download', method: 'GET', suffix: 'download-url', body: undefined },
    {
      action: 'upload',
      method: 'POST',
      suffix: 'upload-url',
      body: { sha256: 'a'.repeat(64), size: 12, contentType: 'application/pdf' },
    },
  ])(
    'a Cashier may not $action an attachment (403 auth.role_required): binary PHI needs a clinical role',
    async ({ method, suffix, body }) => {
      const cashier = await signInAs(await seedSignedInSite(pool), 'Cashier')

      const res = await request(
        cashier,
        method,
        `/api/v1/sync/attachments/${randomUUID()}/${suffix}`,
        body,
      )

      expect(res.status).toBe(403)
      expect(((await res.json()) as { code: string }).code).toBe('auth.role_required')
    },
  )
})

describe('RBAC on the push route', () => {
  it('a Cashier pushing an Observation has it parked forbidden_role and not stored, while its User record applies', async () => {
    const cashier = await signInAs(await seedSignedInSite(pool), 'Cashier')
    const own = userRecord(cashier, cashier.userId, 'Cashier')
    const observation = wireChange(cashier, {
      entityType: 'Observation',
      category: 'clinical',
      authorId: cashier.userId,
      hlc: LATER,
      changedFields: ['code'],
      fields: { code: 'weight', value: 60 },
    })

    const out = await pushChanges(cashier, [own, observation])

    // The User bootstrap is ungated; the clinical write is parked with a terminal reason.
    expect(verdicts(out)).toEqual({
      [own.changeId]: { outcome: 'applied' },
      [observation.changeId]: { outcome: 'review', reason: 'forbidden_role' },
    })
    expect(await storedIds(cashier.siteId, 'Observation')).toEqual([])
  })

  it('a Physician pushing a UserPolicy that grants itself research:reidentify has it parked forbidden_role', async () => {
    const physician = await facilityWithAuthor()
    const selfGrant = wireChange(physician, {
      entityType: 'UserPolicy',
      category: 'config',
      changedFields: ['grant'],
      fields: { userId: TEST_AUTHOR, grant: ['research:reidentify'] },
    })

    const out = await pushChanges(physician, [selfGrant])

    expect(verdicts(out)).toEqual({
      [selfGrant.changeId]: { outcome: 'review', reason: 'forbidden_role' },
    })
    expect(out.acked).toEqual([])
  })
})

describe('server login lockout', () => {
  /** A facility account nobody else touches: lockout state is keyed by facility and username. */
  const newAccount = () => ({ siteId: `lockout-${randomUUID()}`, username: `probe-${randomUUID()}` })
  const isLocked = (account: ReturnType<typeof newAccount>) =>
    isLoginLocked(pool, 'facility', account.siteId, account.username)

  /** `count` wrong passwords typed one after the other. */
  async function failLogins(account: ReturnType<typeof newAccount>, count: number): Promise<void> {
    for (let attempt = 0; attempt < count; attempt++) {
      await recordLoginFailure(pool, 'facility', account.siteId, account.username)
    }
  }

  it('five failed logins stay within the free attempts: the account is not locked', async () => {
    const account = newAccount()

    await failLogins(account, 5)

    expect(await isLocked(account)).toBe(false)
  })

  it('the sixth failed login locks the account: the server will not even check the password', async () => {
    const account = newAccount()

    await failLogins(account, 6)

    expect(await isLocked(account)).toBe(true)
  })

  it('a successful login clears the lock', async () => {
    const account = newAccount()
    await failLogins(account, 6)
    const before = await isLocked(account)

    await recordLoginSuccess(pool, 'facility', account.siteId, account.username)

    expect(before).toBe(true)
    expect(await isLocked(account)).toBe(false)
  })

  // A read-modify-write would let concurrent failures all read failed=0 and collapse to ~1, so the
  // lock would never trigger. The atomic SQL increment must reach 8 and cross the threshold of 5.
  it('eight concurrent failed logins all count and lock the account (no lost update)', async () => {
    const account = newAccount()

    await Promise.all(
      Array.from({ length: 8 }, () =>
        recordLoginFailure(pool, 'facility', account.siteId, account.username),
      ),
    )

    expect(await isLocked(account)).toBe(true)
  })
})

describe('device token expiry', () => {
  /** The cheapest device-authenticated route: it needs the bearer token and nothing else. */
  const syncStatus = (token: string) =>
    createApp(pool).request('/api/v1/sync/status', { headers: { Authorization: `Bearer ${token}` } })

  it('a device token is accepted until it expires, then refused like an unknown token', async () => {
    const facility = await seedSignedInSite(pool)
    const fresh = await syncStatus(facility.token)

    await pool.query("UPDATE devices SET expires_at = now() - interval '1 day' WHERE id = $1", [
      facility.deviceId,
    ])
    const expired = await syncStatus(facility.token)

    expect(fresh.status).toBe(200)
    expect(expired.status).toBe(401)
    expect(((await expired.json()) as { code: string }).code).toBe('auth.invalid_token')
  })
})

describe('park gates', () => {
  /**
   * REPLICATION SCOPE IS A SERVER RULE, not merely a browser one: a well-formed push of a kind the
   * product does not replicate must not land in `entities` or be served back by `/entities/:type`.
   * `DebugRecord` is the local-only kind (a diagnostic probe); Invoice/Payment/Stock* replicate.
   * Anyone may write a `DebugRecord` and its author is known here, so the refusal can only come from
   * the kind.
   */
  it('a push of a non-replicated kind is parked not_replicated, never acknowledged, and stores nothing', async () => {
    const facility = await facilityWithAuthor()
    const probe = wireChange(facility, {
      entityType: 'DebugRecord',
      category: 'system',
      fields: { label: 'probe' },
    })

    const out = await pushChanges(facility, [probe])

    expect(verdicts(out)).toEqual({ [probe.changeId]: { outcome: 'review', reason: 'not_replicated' } })
    // Never acked: the device keeps the change visible instead of believing it landed.
    expect(out.acked).toEqual([])
    // The decisive assertion: the verdict would be worthless if the row landed anyway.
    expect(await storedIds(facility.siteId, 'DebugRecord')).toEqual([])
  })

  it('an Invoice create is applied, acknowledged and stored (cash journal)', async () => {
    const facility = await facilityWithAuthor()
    const invoice = wireChange(facility, {
      entityType: 'Invoice',
      category: 'financial',
      changedFields: ['readableId', 'status', 'lines'],
      fields: {
        patientId: randomUUID(),
        readableId: 'F-26-0001',
        status: 'issued',
        issuedAt: '2026-08-13T09:00:00Z',
        currency: 'XOF',
        lines: [{ label: 'Consult', category: 'consultation', unitPriceXof: 2000, quantity: 1 }],
      },
    })

    const out = await pushChanges(facility, [invoice])

    expect(verdicts(out)).toEqual({ [invoice.changeId]: { outcome: 'applied' } })
    expect(out.acked).toEqual([invoice.changeId])
    expect(await storedIds(facility.siteId, 'Invoice')).toEqual([invoice.entityId])
  })

  it('an in-place update of a stored Payment is parked clinical_inplace_update (append-only journal)', async () => {
    const facility = await facilityWithAuthor()
    const paymentFields = {
      invoiceId: randomUUID(),
      patientId: randomUUID(),
      method: 'cash',
      direction: 'in',
      amountXof: 2000,
      receivedAt: '2026-08-13T09:05:00Z',
    }
    const payment = wireChange(facility, {
      entityType: 'Payment',
      category: 'financial',
      changedFields: ['amountXof'],
      fields: paymentFields,
    })
    const created = await pushChanges(facility, [payment])
    const rewrite = wireChange(facility, {
      entityType: 'Payment',
      category: 'financial',
      op: 'update',
      entityId: payment.entityId,
      hlc: LATER,
      changedFields: ['amountXof'],
      fields: { ...paymentFields, amountXof: 1 },
    })

    const out = await pushChanges(facility, [rewrite])

    expect(verdicts(created)).toEqual({ [payment.changeId]: { outcome: 'applied' } })
    expect(verdicts(out)).toEqual({
      [rewrite.changeId]: { outcome: 'review', reason: 'clinical_inplace_update' },
    })
    expect(out.acked).toEqual([])
  })

  it('the same rewrite sent as a create over the stored Payment is parked too, not applied', async () => {
    const facility = await facilityWithAuthor()
    const paymentFields = {
      invoiceId: randomUUID(),
      patientId: randomUUID(),
      method: 'cash',
      direction: 'in',
      amountXof: 2000,
      receivedAt: '2026-08-13T09:05:00Z',
    }
    const payment = wireChange(facility, {
      entityType: 'Payment',
      category: 'financial',
      changedFields: ['amountXof'],
      fields: paymentFields,
    })
    await pushChanges(facility, [payment])
    const recreate = wireChange(facility, {
      entityType: 'Payment',
      category: 'financial',
      entityId: payment.entityId,
      hlc: LATER,
      changedFields: ['amountXof'],
      fields: { ...paymentFields, amountXof: 1 },
    })

    const out = await pushChanges(facility, [recreate])

    expect(verdicts(out)).toEqual({
      [recreate.changeId]: { outcome: 'review', reason: 'clinical_inplace_update' },
    })
    expect(out.acked).toEqual([])
  })

  /**
   * A poisoned HLC is parked BEFORE it reaches storage. A malformed stamp sorts above every
   * legitimate one and freezes every workstation's pull cursor; an implausibly-future one wins every
   * LWW race for millennia. Parked, never a 400 on the batch.
   */
  it.each([
    // Well-formed but ~year 33000: a peer's real-time clock restarted in the future.
    { stamp: 'a far-future', hlc: '999999999999999:99999:dev-x' },
    // Numerically in the PAST (a future bound alone misses it), yet it sorts ABOVE every 15-digit
    // stamp: it would win every race and poison the cursor.
    { stamp: 'a malformed', hlc: '9:0:dev' },
    // A node containing ':' would corrupt the `millis:counter:deviceId` grammar the pull's
    // `nextSinceHlc` reuses as a cursor, freezing that entity type's pull. The same grammar check
    // refuses it here, before it reaches storage.
    { stamp: 'a colon-in-node', hlc: '001750000700000:00000:dev:x' },
  ])(
    'a change stamped with $stamp HLC is parked implausible_hlc, never acknowledged, and stores nothing (#335)',
    async ({ hlc }) => {
      const facility = await facilityWithAuthor()
      const consent = consentRecord(facility, hlc)

      const out = await pushChanges(facility, [consent])

      expect(verdicts(out)).toEqual({
        [consent.changeId]: { outcome: 'review', reason: 'implausible_hlc' },
      })
      expect(out.acked).toEqual([])
      expect(await storedIds(facility.siteId, 'Consent')).toEqual([])
    },
  )

  it('a poisoned change parks alone: a well-formed change in the same batch still applies (#335)', async () => {
    const facility = await facilityWithAuthor()
    const good = consentRecord(facility, EARLIER)
    const poisoned = consentRecord(facility, '999999999999999:99999:dev-x')

    const out = await pushChanges(facility, [good, poisoned])

    expect(verdicts(out)).toEqual({
      [good.changeId]: { outcome: 'applied' },
      [poisoned.changeId]: { outcome: 'review', reason: 'implausible_hlc' },
    })
    expect(out.acked).toEqual([good.changeId])
  })

  /**
   * CONSENT REPLICATES.
   *
   * It is a clinical AND legal record: leaving it on the single workstation that captured it would
   * let a stolen, replaced or reimaged machine take with it the proof that the patient had
   * consented, while the health-data rules require consent tracking for any secondary use of the
   * data.
   */
  it('a pushed Consent is applied and comes back through the pull route', async () => {
    const facility = await facilityWithAuthor()
    const consent = consentRecord(facility)

    const out = await pushChanges(facility, [consent])
    const consents = await pulled(facility, 'Consent')

    expect(verdicts(out)).toEqual({ [consent.changeId]: { outcome: 'applied' } })
    expect(out.acked).toEqual([consent.changeId])
    expect(consents).toEqual([expect.objectContaining({ id: consent.entityId, decision: 'permit' })])
  })

  // Safe with no dedicated merge arc because a consent is append-only by construction: a revocation
  // is a NEW consent chained by `supersedes`, never an edit. This proves the claim is enforced and
  // not merely believed — if the product ever issues in-place updates, this is what says so.
  it('an in-place rewrite of a stored Consent is parked clinical_inplace_update and the stored decision stands', async () => {
    const facility = await facilityWithAuthor()
    const consent = consentRecord(facility)
    await pushChanges(facility, [consent])
    const rewrite = wireChange(facility, {
      entityType: 'Consent',
      category: 'clinical',
      op: 'update',
      entityId: consent.entityId,
      hlc: LATER,
      changedFields: ['decision'],
      fields: { patientId: consent.patch.patientId, purpose: 'research', decision: 'deny' },
    })

    const out = await pushChanges(facility, [rewrite])
    const consents = await pulled(facility, 'Consent')

    expect(verdicts(out)).toEqual({
      [rewrite.changeId]: { outcome: 'review', reason: 'clinical_inplace_update' },
    })
    expect(out.acked).toEqual([])
    expect(consents).toEqual([expect.objectContaining({ id: consent.entityId, decision: 'permit' })])
  })
})

/**
 * A REPLAY IS A SECOND WRITE PATH.
 *
 * `requeueReviewedChange` must re-derive the author's CURRENT role, not just re-run the author gate:
 * a change parked while its author held a role must not land after that author is demoted — the
 * "role read fresh each request, demotion takes effect at once" contract in auth.ts applies here too.
 */
describe('replay of a parked change', () => {
  it('a requeue after the author was demoted is refused forbidden_role and stores nothing', async () => {
    const facility = await seedSignedInSite(pool)
    // The author starts as a secretary, a role that MAY write Patient, and is a known User (or the
    // change would park as `unknown_author` instead), pushed through the real path so it is sealed.
    const secretaryId = randomUUID()
    await seedFacilityAccount(pool, facility.siteId, secretaryId, 'MedicalSecretary')
    const secretary = userRecord(facility, secretaryId, 'MedicalSecretary')
    const synced = await pushChanges(facility, [secretary])
    // An `update` of a patient the server has never seen parks as `update_without_base`: one of the
    // only two RETRYABLE reasons, hence the only way to reach the replay path.
    const unseenPatientUpdate = wireChange(facility, {
      entityType: 'Patient',
      category: 'demographic',
      op: 'update',
      authorId: secretaryId,
      changedFields: ['familyName'],
      fields: { familyName: 'Sangaré' },
    })
    const parked = await pushChanges(facility, [unseenPatientUpdate])
    await pool.query(`UPDATE facility_users SET role = 'Cashier' WHERE site_id = $1 AND user_id = $2`, [
      facility.siteId,
      secretaryId,
    ])
    // Requeue is an admin surface, so the replay runs from an ItAdmin workstation.
    const admin = await signInAs(facility, 'ItAdmin')

    const requeue = await request(
      admin,
      'POST',
      `/api/v1/sync/review/${unseenPatientUpdate.changeId}/requeue`,
    )

    expect(synced.acked).toEqual([secretary.changeId])
    expect(verdicts(parked)).toEqual({
      [unseenPatientUpdate.changeId]: { outcome: 'review', reason: 'update_without_base' },
    })
    expect(requeue.status).toBe(200)
    expect(await requeue.json()).toMatchObject({ outcome: 'review', reason: 'forbidden_role' })
    // The replay refused, it did not merely relabel.
    expect(await storedIds(facility.siteId, 'Patient')).toEqual([])
  })
})
