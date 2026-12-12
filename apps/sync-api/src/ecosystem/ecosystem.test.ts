/**
 * Account door across establishments: chart, grants, clinician access asks, password lockout.
 * Each test builds its own fixtures so order does not matter.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  CHART_ACCESS_REQUEST_REASON_MAX,
  hashPassword,
  LOGIN_FREE_ATTEMPTS,
  type ChartAccessRequest,
  type EcosystemAccount,
  type EcosystemChart,
  type EcosystemGrant,
  type EcosystemHome,
  type FacilityLoginResponse,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { requirePayloadKeyring } from '../config.js'
import { decryptField, encryptPayload } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { upsertFacilityUser } from '../facility/service.js'
import {
  ecosystemLoginRateLimiter,
  ecosystemReadRateLimiter,
  ecosystemWriteRateLimiter,
} from '../runtime/rateLimit.js'
import { openTestPool, syncAuthHeaders } from '../sync/testHelpers.js'
import { linkMembership, linkPatient, requestChartAccess, sharedRecord } from './service.js'
import { ECOSYSTEM_SESSION_HEADER } from './session.js'

const PASSWORD = 'SecurePass2024!'
const WRONG_PASSWORD = 'wrong-password-1'
const MOTIVE = 'Second avis pour la fièvre'
const DAY_MS = 24 * 60 * 60 * 1000
const INVALID_CREDENTIALS = { status: 401, code: 'auth.invalid_credentials' }
const LINKED = { ok: true, body: { ok: true } }
/** Whoever at the establishment makes a link, where a test does not look at who it was. */
const STAFF = { userId: randomUUID(), deviceId: randomUUID() }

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

// ── Factories ──────────────────────────────────────────────────────────────────────────────────

/** An active, verified establishment of its own. */
async function establishment(name: string): Promise<string> {
  const siteId = `eco-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO sites (id, name, code_prefix, status, verified_at)
     VALUES ($1, $2, 'ECO', 'active', now())`,
    [siteId, name],
  )
  // Column default is DEFAULT_SITE_SECURITY (MFA on). This suite is about membership and
  // grants, not the second factor — same password-only opt-out as sync/testHelpers.
  await pool.query(
    `UPDATE sites
        SET security_settings = security_settings || '{"mfaNewDeviceEnabled":false,"mfaMandatory":false}'::jsonb
      WHERE id = $1`,
    [siteId],
  )
  return siteId
}

/** One clinical entity of a patient, sealed as the push path stores it. */
async function storeEntity(
  siteId: string,
  payload: { id: string; kind: string } & Record<string, unknown>,
  subjectId: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
     VALUES ($1, $2, $3, $4, 1, '000000000000001:00001:eco', $5)`,
    [
      payload.id,
      siteId,
      payload.kind,
      JSON.stringify(encryptPayload(requirePayloadKeyring(), siteId, payload)),
      subjectId,
    ],
  )
}

async function storePatient(siteId: string): Promise<string> {
  const id = randomUUID()
  await storeEntity(siteId, { id, kind: 'Patient', patientId: id }, id)
  return id
}

async function storeVisit(
  siteId: string,
  patientId: string,
  fields: Record<string, unknown>,
): Promise<string> {
  const id = randomUUID()
  await storeEntity(
    siteId,
    { id, kind: 'Encounter', patientId, status: 'finished', ...fields },
    patientId,
  )
  return id
}

/** A workstation merges `duplicateId` into `survivorId`: the duplicate is deleted and points at it. */
async function merge(siteId: string, duplicateId: string, survivorId: string): Promise<void> {
  const payload = {
    id: duplicateId,
    kind: 'Patient',
    patientId: duplicateId,
    del: 1,
    mergedInto: survivorId,
  }
  await pool.query(
    `UPDATE entities SET payload = $3, deleted_at = now() WHERE site_id = $1 AND id = $2`,
    [siteId, duplicateId, JSON.stringify(encryptPayload(requirePayloadKeyring(), siteId, payload))],
  )
}

/** A facility account at `siteId`, as an administrator creates it. */
async function facilityAccount(
  siteId: string,
  role: string,
): Promise<{ userId: string; username: string }> {
  const userId = randomUUID()
  const username = `user-${userId.slice(0, 8)}`
  await pool.query(
    `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
     VALUES ($1, $2, $3, $4, $5, '{}')`,
    [siteId, userId, username, role, role],
  )
  return { userId, username }
}

interface Account {
  login: string
  session: string
  personId: string
}

/** A registered account with a login of its own. */
async function register(displayName: string): Promise<Account> {
  const login = `eco-${randomUUID().slice(0, 8)}`
  const res = await accountDoor('POST', '/register', {
    body: { login, password: PASSWORD, displayName },
  })
  expect(res.status).toBe(201)
  const home = (await res.json()) as EcosystemHome
  return { login, session: home.session, personId: home.person.id }
}

/** An account that works at `siteId` as a new facility account of `role`, confirmed by its holder. */
async function member(
  siteId: string,
  role: string,
  displayName: string,
): Promise<Account & { userId: string; username: string }> {
  const account = await register(displayName)
  const facilityUser = await facilityAccount(siteId, role)
  await worksAt(siteId, account, facilityUser.userId)
  return { ...account, ...facilityUser }
}

/** The establishment names the account as its staff, and the holder confirms it. */
async function worksAt(siteId: string, account: Account, facilityUserId: string): Promise<void> {
  expect(await linkMembership(pool, siteId, { login: account.login, facilityUserId }, STAFF)).toEqual(
    LINKED,
  )
  expect((await confirmWorkplace(siteId, account.session)).status).toBe(200)
}

function confirmWorkplace(siteId: string, session: string, password = PASSWORD): Promise<Response> {
  return accountDoor('POST', `/memberships/${siteId}/confirm`, { session, body: { password } })
}

/** Patient linked at two sites: Cabinet Nord has ordinary + sensitive visit; Centre Sud one visit. */
async function patientOfTwoEstablishments() {
  const cabinet = await establishment('Cabinet Nord')
  const centre = await establishment('Centre Sud')
  const cabinetPatient = await storePatient(cabinet)
  const centrePatient = await storePatient(centre)
  const ordinaryVisit = await storeVisit(cabinet, cabinetPatient, {
    periodStart: '2026-03-01T09:00:00.000Z',
    type: { text: 'Consultation' },
  })
  const sensitiveVisit = await storeVisit(cabinet, cabinetPatient, {
    sensitive: true,
    periodStart: '2026-04-01T09:00:00.000Z',
    type: { text: 'Entretien' },
  })
  const sensitiveCondition = randomUUID()
  await storeEntity(
    cabinet,
    {
      id: sensitiveCondition,
      kind: 'Condition',
      patientId: cabinetPatient,
      clinicalStatus: 'active',
      recordedAt: '2026-04-01T09:10:00.000Z',
      label: 'Suivi confidentiel',
      encounterId: sensitiveVisit,
    },
    cabinetPatient,
  )
  await storeVisit(centre, centrePatient, {
    periodStart: '2026-05-01T09:00:00.000Z',
    type: { text: 'Contrôle' },
  })
  const patient = await register('Amina Diarra')
  expect(
    await linkPatient(pool, cabinet, { login: patient.login, patientId: cabinetPatient }, STAFF),
  ).toEqual(LINKED)
  expect(
    await linkPatient(pool, centre, { login: patient.login, patientId: centrePatient }, STAFF),
  ).toEqual(LINKED)
  return {
    cabinet,
    centre,
    cabinetPatient,
    centrePatient,
    ordinaryVisit,
    sensitiveVisit,
    sensitiveCondition,
    patient,
  }
}

type World = Awaited<ReturnType<typeof patientOfTwoEstablishments>>

/** A Physician of Centre Sud who entered it from their account: a signed-in workstation. */
async function physicianAtWorkstation(world: World) {
  const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
  const entered = await enter(doctor.session, {
    siteId: world.centre,
    password: PASSWORD,
    deviceId: randomUUID(),
  })
  expect(entered.status).toBe(200)
  const facility = (await entered.json()) as FacilityLoginResponse
  return {
    ...doctor,
    headers: syncAuthHeaders(facility.deviceToken, facility.personSession, {
      'Content-Type': 'application/json',
    }),
  }
}

/** A Physician of Centre Sud has asked the patient to open their other establishments. */
async function pendingAsk() {
  const world = await patientOfTwoEstablishments()
  const doctor = await physicianAtWorkstation(world)
  expect((await askAccess(world, doctor.headers, MOTIVE)).status).toBe(201)
  return { world, doctor, requestId: await onePendingRequestId(world) }
}

// ── Acts and reads ─────────────────────────────────────────────────────────────────────────────

/** A request to the account door, carrying the account session when one is given. */
async function accountDoor(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  options: { session?: string; body?: unknown } = {},
): Promise<Response> {
  return createApp(pool).request(`/api/v1/ecosystem${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(options.session ? { [ECOSYSTEM_SESSION_HEADER]: options.session } : {}),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
}

async function codeOf(res: Response): Promise<string | undefined> {
  return ((await res.json()) as { code?: string }).code
}

function signIn(login: string, password: string): Promise<Response> {
  return accountDoor('POST', '/login', { body: { login, password } })
}

function enter(session: string | undefined, body: Record<string, unknown>): Promise<Response> {
  return accountDoor('POST', '/enter', { session, body })
}

/** The patient opens Cabinet Nord to the account `granteeLogin`. */
function requestGrant(world: World, granteeLogin: string, duration?: string): Promise<Response> {
  return accountDoor('POST', '/grants', {
    session: world.patient.session,
    body: { granteeLogin, sourceSiteId: world.cabinet, ...(duration ? { duration } : {}) },
  })
}

async function grantCabinet(
  world: World,
  granteeLogin: string,
  duration?: string,
): Promise<EcosystemGrant> {
  const res = await requestGrant(world, granteeLogin, duration)
  expect(res.status).toBe(201)
  return (await res.json()) as EcosystemGrant
}

/** What a clinician of Centre Sud sees of the patient's other establishments. */
function sharedRecordFor(world: World, clinician: { userId: string }) {
  return sharedRecord(pool, {
    siteId: world.centre,
    facilityUserId: clinician.userId,
    patientId: world.centrePatient,
    deviceId: randomUUID(),
  })
}

async function ownChart(world: World): Promise<EcosystemChart> {
  const res = await accountDoor('GET', '/chart', { session: world.patient.session })
  expect(res.status).toBe(200)
  return (await res.json()) as EcosystemChart
}

/** From Centre Sud's chart, the clinician asks the patient to open their other establishments. */
async function askAccess(
  world: World,
  headers: Record<string, string>,
  reason?: string,
): Promise<Response> {
  return createApp(pool).request('/api/v1/facility/ecosystem/access-request', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      patientId: world.centrePatient,
      ...(reason === undefined ? {} : { reason }),
    }),
  })
}

async function readSharedRecordOverHttp(
  headers: Record<string, string>,
  patientId: string,
): Promise<Response> {
  return createApp(pool).request('/api/v1/facility/ecosystem/shared-record', {
    method: 'POST',
    headers,
    body: JSON.stringify({ patientId }),
  })
}

/** The requests waiting for the patient's answer, as their account page lists them. */
async function pendingRequests(world: World): Promise<ChartAccessRequest[]> {
  const res = await accountDoor('GET', '/me', { session: world.patient.session })
  expect(res.status).toBe(200)
  return ((await res.json()) as { accessRequests: ChartAccessRequest[] }).accessRequests
}

/** The id of the one request waiting for the patient's answer. */
async function onePendingRequestId(world: World): Promise<string> {
  const requests = await pendingRequests(world)
  expect(requests).toHaveLength(1)
  return requests[0]?.id ?? ''
}

function answer(
  requestId: string,
  session: string,
  sourceSiteIds: string[],
  duration?: string,
): Promise<Response> {
  return accountDoor('POST', `/access-requests/${requestId}`, {
    session,
    body: { sourceSiteIds, ...(duration ? { duration } : {}) },
  })
}

async function storedRequestsAt(siteId: string) {
  const { rows } = await pool.query<{ reason_enc: string | null }>(
    'SELECT reason_enc FROM chart_access_requests WHERE site_id = $1',
    [siteId],
  )
  return rows
}

/** The end of every grant the patient gave has passed: the clock cannot be moved, so the rows are. */
async function endGrantsOf(world: World): Promise<void> {
  await pool.query(
    `UPDATE chart_grants SET expires_at = now() - interval '1 minute' WHERE patient_person_id = $1`,
    [world.patient.personId],
  )
}

/** Whole days from now until `iso`: 1 for a grant that ends at this time tomorrow. */
function daysUntil(iso: string | null | undefined): number {
  return Math.round((Date.parse(iso ?? '') - Date.now()) / DAY_MS)
}

// ── Lockout helpers ────────────────────────────────────────────────────────────────────────────

/** The account-password lockout row of a login, as the server keeps it. */
async function lockOf(login: string) {
  const { rows } = await pool.query<{ failed: number; locked_until: Date | null }>(
    `SELECT failed, locked_until FROM login_attempts
     WHERE scope = 'ecosystem' AND site_id = '' AND username = $1`,
    [login],
  )
  return rows[0] ?? null
}

/** `times` attempts one after the other, each as its status and problem code. */
async function attemptsInTurn(
  times: number,
  attempt: () => Promise<Response>,
): Promise<{ status: number; code: string | undefined }[]> {
  const outcomes = []
  for (let n = 0; n < times; n++) {
    const res = await attempt()
    outcomes.push({ status: res.status, code: await codeOf(res) })
  }
  return outcomes
}

/** Lock the account password the way a guesser does: one wrong password past the free ones. */
async function lockOut(login: string): Promise<void> {
  await attemptsInTurn(LOGIN_FREE_ATTEMPTS + 1, () => signIn(login, WRONG_PASSWORD))
  expect((await lockOf(login))?.locked_until?.getTime()).toBeGreaterThan(Date.now())
}

/** The lock's time has run out: the clock cannot be moved, so the row is. */
async function letLockRunOut(login: string): Promise<void> {
  await pool.query(
    `UPDATE login_attempts SET locked_until = now() - interval '1 second'
     WHERE scope = 'ecosystem' AND site_id = '' AND username = $1`,
    [login],
  )
}

// ── Tests ──────────────────────────────────────────────────────────────────────────────────────

describe('account tables', () => {
  it.each([
    'persons',
    'person_memberships',
    'patient_links',
    'chart_grants',
    'chart_access_requests',
    'person_mfa_challenges',
  ])('the tenant role cannot read the account table %s', async (table) => {
    const site = await establishment('Cabinet Nord')

    const read = withTenant(pool, site, (client) => client.query(`SELECT 1 FROM ${table}`))

    await expect(read).rejects.toThrow(/permission denied/)
  })
})

describe('registering and signing in', () => {
  it('registers an account under the login it was given', async () => {
    const login = `eco-${randomUUID().slice(0, 8)}`

    const res = await accountDoor('POST', '/register', {
      body: { login, password: PASSWORD, displayName: 'Amina Diarra' },
    })

    expect(res.status).toBe(201)
    expect(((await res.json()) as EcosystemHome).person.login).toBe(login)
  })

  it('refuses a second account whose login differs only in letter case', async () => {
    const taken = await register('Amina Diarra')

    const res = await accountDoor('POST', '/register', {
      body: { login: taken.login.toUpperCase(), password: PASSWORD, displayName: 'Autre' },
    })

    expect(res.status).toBe(409)
    expect(await codeOf(res)).toBe('user.username_taken')
  })

  it('answers a wrong password and an unknown login with the same refusal', async () => {
    const account = await register('Amina Diarra')

    const wrong = await signIn(account.login, 'not-the-password1')
    const unknown = await signIn('eco-nobody-xx', 'not-the-password1')

    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(await codeOf(wrong)).toBe('auth.invalid_credentials')
    expect(await codeOf(unknown)).toBe('auth.invalid_credentials')
  })

  it("a patient's sign-in lists every establishment holding their record, and no membership", async () => {
    const world = await patientOfTwoEstablishments()

    const res = await signIn(world.patient.login, PASSWORD)

    expect(res.status).toBe(200)
    const home = (await res.json()) as EcosystemHome
    expect(home.records.map((record) => record.siteName).sort()).toEqual(['Cabinet Nord', 'Centre Sud'])
    expect(home.memberships).toEqual([])
  })
})

describe("the patient's own chart", () => {
  it('refuses to show a chart without an account session', async () => {
    const res = await accountDoor('GET', '/chart')

    expect(res.status).toBe(401)
  })

  it('shows the patient every visit, the sensitive one marked as sensitive', async () => {
    const world = await patientOfTwoEstablishments()

    const chart = await ownChart(world)

    expect(chart.establishments).toContainEqual(
      expect.objectContaining({
        siteId: world.cabinet,
        facts: expect.arrayContaining([
          expect.objectContaining({ entityId: world.sensitiveVisit, sensitive: true }),
          expect.objectContaining({ entityId: world.ordinaryVisit }),
        ]),
      }),
    )
  })
})

describe('an account whose record was merged into another', () => {
  /** Cabinet Nord merges the linked record into one that has a visit of its own. */
  async function mergedAtCabinet() {
    const world = await patientOfTwoEstablishments()
    const survivor = await storePatient(world.cabinet)
    const laterVisit = await storeVisit(world.cabinet, survivor, {
      periodStart: '2026-06-01T09:00:00.000Z',
      type: { text: 'Consultation' },
    })
    await merge(world.cabinet, world.cabinetPatient, survivor)
    return { world, survivor, laterVisit }
  }
  const factsOf = (
    establishments: readonly { siteId: string; facts: { entityId: string }[] }[],
    siteId: string,
  ) =>
    establishments
      .filter((place) => place.siteId === siteId)
      .map((place) => place.facts.map((fact) => fact.entityId))

  it('shows what was done before the merge and after it', async () => {
    const { world, laterVisit } = await mergedAtCabinet()

    const [facts, ...more] = factsOf((await ownChart(world)).establishments, world.cabinet)

    expect(more).toEqual([])
    expect(facts).toContain(laterVisit)
    expect(facts).toContain(world.ordinaryVisit)
  })

  it('opens both to the granted clinician, and the sensitive visit to nobody', async () => {
    const { world, laterVisit } = await mergedAtCabinet()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await grantCabinet(world, doctor.login)

    const [facts] = factsOf((await sharedRecordFor(world, doctor)).establishments, world.cabinet)

    expect(facts).toEqual([laterVisit, world.ordinaryVisit])
  })

  it('is found from the chart of the record that stays', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await physicianAtWorkstation(world)
    await grantCabinet(world, doctor.login)
    const survivor = await storePatient(world.centre)
    await merge(world.centre, world.centrePatient, survivor)
    const staying = { ...world, centrePatient: survivor }

    expect((await sharedRecordFor(staying, doctor)).patientLinked).toBe(true)
    expect((await askAccess(staying, doctor.headers, MOTIVE)).status).toBe(201)
  })

  it('cannot be linked to another account through the record that stays', async () => {
    const { world, survivor } = await mergedAtCabinet()
    const other = await register('Binta Keita')

    expect(
      await linkPatient(pool, world.cabinet, { login: other.login, patientId: survivor }, STAFF),
    ).toEqual({ ok: false, code: 'ecosystem.link_conflict' })
    expect(
      await linkPatient(pool, world.cabinet, { login: world.patient.login, patientId: survivor }, STAFF),
    ).toEqual(LINKED)
  })

  it('keeps to its own record when another account holds the one that stays', async () => {
    const world = await patientOfTwoEstablishments()
    const other = await register('Binta Keita')
    const survivor = await storePatient(world.cabinet)
    const theirs = await storeVisit(world.cabinet, survivor, {
      periodStart: '2026-06-01T09:00:00.000Z',
      type: { text: 'Consultation' },
    })
    await linkPatient(pool, world.cabinet, { login: other.login, patientId: survivor }, STAFF)
    await merge(world.cabinet, world.cabinetPatient, survivor)

    const mine = factsOf((await ownChart(world)).establishments, world.cabinet)
    const others = factsOf((await ownChart({ ...world, patient: other })).establishments, world.cabinet)

    expect(mine.flat()).toContain(world.ordinaryVisit)
    expect(mine.flat()).not.toContain(theirs)
    expect(others).toEqual([[theirs]])
  })
})

describe('an account linked to two records of one establishment', () => {
  async function linkedTwice() {
    const world = await patientOfTwoEstablishments()
    const second = await storePatient(world.cabinet)
    expect(
      await linkPatient(pool, world.cabinet, { login: world.patient.login, patientId: second }, STAFF),
    ).toEqual(LINKED)
    return { world, second }
  }

  it('shows the establishment once when they are merged', async () => {
    const { world, second } = await linkedTwice()
    await merge(world.cabinet, world.cabinetPatient, second)

    const places = (await ownChart(world)).establishments.map((place) => place.siteId)

    expect(places.filter((siteId) => siteId === world.cabinet)).toHaveLength(1)
  })

  it('can open the establishment to a clinician, then detach it and close that access', async () => {
    const { world } = await linkedTwice()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await grantCabinet(world, doctor.login)

    const res = await accountDoor('DELETE', `/records/${world.cabinet}`, {
      session: world.patient.session,
    })

    expect(res.status).toBe(200)
    expect((await ownChart(world)).grants).toEqual([])
  })
})

describe('a grant from the patient', () => {
  it('refuses to open a record to an account with no clinical role', async () => {
    const world = await patientOfTwoEstablishments()
    const secretary = await member(world.centre, 'MedicalSecretary', 'Accueil')

    const res = await requestGrant(world, secretary.login)

    expect(res.status).toBe(403)
    expect(await codeOf(res)).toBe('ecosystem.grant_refused')
  })

  it('refuses a patient who is also a clinician opening their own record to themselves', async () => {
    const world = await patientOfTwoEstablishments()
    const ownPost = await facilityAccount(world.centre, 'Physician')
    await worksAt(world.centre, world.patient, ownPost.userId)

    const res = await requestGrant(world, world.patient.login)

    expect(res.status).toBe(403)
    expect(await codeOf(res)).toBe('ecosystem.grant_refused')
  })

  it('the grant table itself refuses a grant from a person to themselves', async () => {
    const world = await patientOfTwoEstablishments()

    const selfGrant = pool.query(
      `INSERT INTO chart_grants (id, patient_person_id, grantee_person_id, site_id)
       VALUES ($1, $2, $2, $3)`,
      [randomUUID(), world.patient.personId, world.cabinet],
    )

    await expect(selfGrant).rejects.toMatchObject({ code: '23514' })
  })

  it('a grant without a duration names the source establishment and lasts until revoked', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')

    const res = await requestGrant(world, doctor.login)

    expect(res.status).toBe(201)
    const grant = (await res.json()) as EcosystemGrant
    expect(grant.sourceSiteName).toBe('Cabinet Nord')
    expect(grant.expiresAt).toBeNull()
  })

  it('the granted clinician sees the opened establishment without the sensitive visit', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await grantCabinet(world, doctor.login)

    const shared = await sharedRecordFor(world, doctor)

    expect(shared.patientLinked).toBe(true)
    expect(shared.establishments.map((row) => row.siteId)).toEqual([world.cabinet])
    expect(shared.establishments[0]?.grantExpiresAt).toBeNull()
    const opened = shared.establishments[0]?.facts.map((fact) => fact.entityId)
    expect(opened).toContain(world.ordinaryVisit)
    expect(opened).not.toContain(world.sensitiveVisit)
    expect(opened).not.toContain(world.sensitiveCondition)
  })

  it('the granted clinician sees the allergies known at the opened establishment', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await storeEntity(
      world.cabinet,
      {
        id: randomUUID(),
        kind: 'AllergyIntolerance',
        patientId: world.cabinetPatient,
        allergenLabel: 'Pénicilline',
        clinicalStatus: 'active',
        verificationStatus: 'confirmed',
        recordedAt: '2026-03-01T09:30:00.000Z',
      },
      world.cabinetPatient,
    )
    await grantCabinet(world, doctor.login)

    const shared = await sharedRecordFor(world, doctor)

    expect(shared.establishments[0]?.facts).toContainEqual(
      expect.objectContaining({ kind: 'allergy', title: 'Pénicilline' }),
    )
  })

  it('the granted clinician sees every medicine prescribed there, and those taken outside', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    const lines = [
      { label: 'Amoxicilline 500 mg', dosage: '1 gélule x3/j', durationDays: 7 },
      { label: 'Ibuprofène 400 mg', dosage: '1 comprimé x2/j', durationDays: 5 },
    ]
    for (const entity of [
      { kind: 'Prescription', status: 'active', prescribedAt: '2026-03-01T09:30:00.000Z', lines },
      {
        kind: 'MedicationStatement',
        status: 'active',
        recordedAt: '2026-03-01T09:31:00.000Z',
        label: 'Warfarine',
      },
    ]) {
      await storeEntity(
        world.cabinet,
        { id: randomUUID(), patientId: world.cabinetPatient, ...entity },
        world.cabinetPatient,
      )
    }
    await grantCabinet(world, doctor.login)

    const facts = (await sharedRecordFor(world, doctor)).establishments[0]?.facts

    expect(facts).toContainEqual(expect.objectContaining({ kind: 'prescription', medicines: lines }))
    expect(facts).toContainEqual(expect.objectContaining({ kind: 'treatment', title: 'Warfarine' }))
  })

  it("the patient's chart shows who read an opened establishment", async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await grantCabinet(world, doctor.login)
    await sharedRecordFor(world, doctor)

    const chart = await ownChart(world)

    expect(chart.sharedReads).toEqual([
      expect.objectContaining({ readerLogin: doctor.login, sourceSiteId: world.cabinet }),
    ])
  })

  it('a colleague the patient did not grant sees nothing of the other establishment', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    const colleague = await member(world.centre, 'Physician', 'Dr Awa')
    await grantCabinet(world, doctor.login)

    const shared = await sharedRecordFor(world, colleague)

    expect(shared.establishments).toEqual([])
  })

  it('another account cannot revoke a grant it did not give', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    const grant = await grantCabinet(world, doctor.login)
    const stranger = await register('Étranger')

    const res = await accountDoor('DELETE', `/grants/${grant.id}`, { session: stranger.session })

    expect(res.status).toBe(403)
    expect((await sharedRecordFor(world, doctor)).establishments.map((row) => row.siteId)).toEqual([
      world.cabinet,
    ])
  })

  it('a one-day grant ends a day from now', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')

    const res = await requestGrant(world, doctor.login, '1d')

    expect(res.status).toBe(201)
    expect(daysUntil(((await res.json()) as EcosystemGrant).expiresAt)).toBe(1)
  })

  it('a grant that has ended no longer opens the establishment', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await grantCabinet(world, doctor.login, '1d')
    await endGrantsOf(world)

    const shared = await sharedRecordFor(world, doctor)

    expect(shared.establishments).toEqual([])
  })

  it('granting the same clinician the same establishment again rewrites the end of the one live grant', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    const untilRevoked = await grantCabinet(world, doctor.login)

    const timed = await grantCabinet(world, doctor.login, '1d')

    expect(timed.id).toBe(untilRevoked.id)
    expect(daysUntil(timed.expiresAt)).toBe(1)
    expect(daysUntil((await sharedRecordFor(world, doctor)).establishments[0]?.grantExpiresAt)).toBe(1)
  })

  it('revoking a grant closes the establishment to the clinician', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    const grant = await grantCabinet(world, doctor.login)

    const res = await accountDoor('DELETE', `/grants/${grant.id}`, { session: world.patient.session })

    expect(res.status).toBe(200)
    expect((await sharedRecordFor(world, doctor)).establishments).toEqual([])
  })

  it('detaching a record revokes every grant it backed', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await grantCabinet(world, doctor.login)

    const res = await accountDoor('DELETE', `/records/${world.cabinet}`, {
      session: world.patient.session,
    })

    expect(res.status).toBe(200)
    expect((await ownChart(world)).grants).toEqual([])
    expect((await sharedRecordFor(world, doctor)).establishments).toEqual([])
  })

  it("detaching a record is journalled at that establishment in the patient's name", async () => {
    const world = await patientOfTwoEstablishments()

    await accountDoor('DELETE', `/records/${world.cabinet}`, { session: world.patient.session })

    const { rows } = await pool.query<{ user_id: string; target_type: string }>(
      `SELECT user_id, target_type FROM access_audit WHERE site_id = $1 AND action = 'ecosystem.unlink'`,
      [world.cabinet],
    )
    expect(rows).toEqual([{ user_id: world.patient.personId, target_type: 'Patient' }])
  })

  it('the facility shared-record route refuses a caller without a signed-in workstation', async () => {
    const res = await readSharedRecordOverHttp({ 'Content-Type': 'application/json' }, randomUUID())

    expect(res.status).toBe(401)
  })
})

describe('entering an establishment from the account', () => {
  it('refuses to enter without an account session', async () => {
    const site = await establishment('Centre Sud')

    const res = await enter(undefined, { siteId: site, password: PASSWORD, deviceId: randomUUID() })

    expect(res.status).toBe(401)
  })

  it('refuses to enter with a wrong password, and enrols no workstation', async () => {
    const site = await establishment('Centre Sud')
    const doctor = await member(site, 'Physician', 'Dr Moussa')
    const deviceId = randomUUID()

    const res = await enter(doctor.session, { siteId: site, password: 'not-the-password1', deviceId })

    expect(res.status).toBe(401)
    expect(await codeOf(res)).toBe('auth.invalid_credentials')
    expect((await pool.query('SELECT 1 FROM devices WHERE id = $1', [deviceId])).rowCount).toBe(0)
  })

  it.each([
    {
      who: 'an account with no membership at all',
      entrant: async (world: World) => ({ session: world.patient.session, siteId: world.centre }),
    },
    {
      who: 'a member of another establishment',
      entrant: async (world: World) => ({
        session: (await member(world.centre, 'Physician', 'Dr Moussa')).session,
        siteId: world.cabinet,
      }),
    },
  ])('refuses entry to an establishment the account is not a member of: $who', async ({ entrant }) => {
    const world = await patientOfTwoEstablishments()
    const { session, siteId } = await entrant(world)

    const res = await enter(session, { siteId, password: PASSWORD, deviceId: randomUUID() })

    expect(res.status).toBe(403)
    expect(await codeOf(res)).toBe('ecosystem.membership_required')
  })

  it('a member enters with the account password and gets the session of their facility account', async () => {
    const site = await establishment('Centre Sud')
    const doctor = await member(site, 'Physician', 'Dr Moussa')
    const deviceId = randomUUID()

    const res = await enter(doctor.session, {
      siteId: site,
      password: PASSWORD,
      deviceId,
      deviceLabel: 'Poste 1',
    })

    expect(res.status).toBe(200)
    const facility = (await res.json()) as FacilityLoginResponse
    expect(facility.user).toMatchObject({
      userId: doctor.userId,
      username: doctor.username,
      role: 'Physician',
    })
    expect(facility.site.siteId).toBe(site)
    expect(facility.personSession.split('.')).toHaveLength(3)
    const device = await pool.query('SELECT site_id, user_id FROM devices WHERE id = $1', [deviceId])
    expect(device.rows).toEqual([{ site_id: site, user_id: doctor.userId }])
    const renewed = await createApp(pool).request('/api/v1/facility/session/renew', {
      method: 'POST',
      headers: syncAuthHeaders(facility.deviceToken, facility.personSession),
    })
    expect(renewed.status).toBe(200)
  })
})

describe('a clinician asks the patient for access', () => {
  it('an ask is pending, and asking again while it is unanswered returns the same request', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await physicianAtWorkstation(world)

    const first = await askAccess(world, doctor.headers, MOTIVE)
    const again = await askAccess(world, doctor.headers)

    expect(first.status).toBe(201)
    expect(again.status).toBe(201)
    const firstState = (await first.json()) as { status: string; at: string }
    expect(firstState.status).toBe('pending')
    expect(await again.json()).toEqual(firstState)
    expect(await storedRequestsAt(world.centre)).toHaveLength(1)
  })

  it('seals the motive at rest, and it opens to exactly what the clinician wrote', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await physicianAtWorkstation(world)

    await askAccess(world, doctor.headers, MOTIVE)

    const [stored] = await storedRequestsAt(world.centre)
    expect(stored?.reason_enc).toMatch(/^v1\.k\d+:/)
    expect(stored?.reason_enc).not.toContain('fièvre')
    expect(decryptField(requirePayloadKeyring(), world.centre, stored?.reason_enc ?? null)).toBe(MOTIVE)
  })

  it('refuses a motive over the limit rather than cutting it', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await physicianAtWorkstation(world)

    const res = await askAccess(world, doctor.headers, `${'x'.repeat(CHART_ACCESS_REQUEST_REASON_MAX)}!`)

    expect(res.status).toBe(400)
    expect(await codeOf(res)).toBe('validation.failed')
    expect(await storedRequestsAt(world.centre)).toEqual([])
  })

  it('refuses a chart-access request from an unverified workplace', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await pool.query('UPDATE sites SET verified_at = NULL WHERE id = $1', [world.centre])

    const result = await requestChartAccess(pool, {
      siteId: world.centre,
      facilityUserId: doctor.userId,
      patientId: world.centrePatient,
      deviceId: randomUUID(),
    })

    expect(result).toEqual({ ok: false, code: 'site.unverified' })
  })

  it('a pending ask opens nothing, and the clinician sees it pending', async () => {
    const { world, doctor } = await pendingAsk()

    const shared = await sharedRecordFor(world, doctor)

    expect(shared.establishments).toEqual([])
    expect(shared.request?.status).toBe('pending')
  })

  it('the clinician reads the shared record with the patient id in the request body', async () => {
    const { world, doctor } = await pendingAsk()

    const res = await readSharedRecordOverHttp(doctor.headers, world.centrePatient)

    expect(res.status).toBe(200)
    expect(((await res.json()) as { request: { status: string } | null }).request?.status).toBe(
      'pending',
    )
  })

  it('has no shared-record read that puts the patient id in a URL', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await physicianAtWorkstation(world)

    const res = await createApp(pool).request(
      `/api/v1/facility/ecosystem/shared-record?patientId=${world.centrePatient}`,
      { headers: doctor.headers },
    )

    expect(res.status).toBe(404)
  })

  it('refuses a shared-record read whose patient id is not a UUID', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await physicianAtWorkstation(world)

    const res = await readSharedRecordOverHttp(doctor.headers, 'not-a-uuid')

    expect(res.status).toBe(400)
  })

  it("the patient sees the pending ask with the clinician's name, workplace and motive", async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await physicianAtWorkstation(world)
    await askAccess(world, doctor.headers, MOTIVE)

    const requests = await pendingRequests(world)

    expect(requests).toEqual([
      expect.objectContaining({
        requesterName: 'Dr Moussa',
        workplaceSiteId: world.centre,
        reason: MOTIVE,
      }),
    ])
  })

  it('only the patient a request names can answer it', async () => {
    const { world, doctor, requestId } = await pendingAsk()

    const res = await answer(requestId, doctor.session, [world.cabinet])

    expect(res.status).toBe(404)
    expect(await codeOf(res)).toBe('ecosystem.request_not_found')
    expect(await pendingRequests(world)).toHaveLength(1)
  })

  it("an answer never opens the requester's own workplace", async () => {
    const { world, requestId } = await pendingAsk()

    const res = await answer(requestId, world.patient.session, [world.centre])

    expect(res.status).toBe(403)
    expect(await codeOf(res)).toBe('ecosystem.request_refused')
    expect(await pendingRequests(world)).toHaveLength(1)
  })

  it('approving opens the chosen establishment to the requester for the chosen time', async () => {
    const { world, requestId } = await pendingAsk()

    const res = await answer(requestId, world.patient.session, [world.cabinet], '7d')

    expect(res.status).toBe(200)
    const outcome = (await res.json()) as { status: string; grants: EcosystemGrant[] }
    expect(outcome.status).toBe('approved')
    expect(outcome.grants.map((grant) => grant.sourceSiteId)).toEqual([world.cabinet])
    expect(daysUntil(outcome.grants[0]?.expiresAt)).toBe(7)
  })

  it("an answered request leaves the patient's queue and cannot be answered again", async () => {
    const { world, requestId } = await pendingAsk()
    expect((await answer(requestId, world.patient.session, [world.cabinet])).status).toBe(200)

    const again = await answer(requestId, world.patient.session, [world.cabinet])

    expect(again.status).toBe(404)
    expect(await pendingRequests(world)).toEqual([])
  })

  it('after approval the clinician sees the opened establishment without the sensitive visit', async () => {
    const { world, doctor, requestId } = await pendingAsk()
    expect((await answer(requestId, world.patient.session, [world.cabinet], '7d')).status).toBe(200)

    const shared = await sharedRecordFor(world, doctor)

    expect(shared.establishments.map((row) => row.siteId)).toEqual([world.cabinet])
    expect(daysUntil(shared.establishments[0]?.grantExpiresAt)).toBe(7)
    const opened = shared.establishments[0]?.facts.map((fact) => fact.entityId)
    expect(opened).toContain(world.ordinaryVisit)
    expect(opened).not.toContain(world.sensitiveVisit)
    expect(shared.request?.status).toBe('approved')
  })

  it('once the approved time has passed the clinician loses the opened establishment', async () => {
    const { world, doctor, requestId } = await pendingAsk()
    expect((await answer(requestId, world.patient.session, [world.cabinet], '7d')).status).toBe(200)
    await endGrantsOf(world)

    const shared = await sharedRecordFor(world, doctor)

    expect(shared.establishments).toEqual([])
  })

  it('a later ask can be declined, and what was already opened stays open', async () => {
    const { world, doctor, requestId } = await pendingAsk()
    expect((await answer(requestId, world.patient.session, [world.cabinet])).status).toBe(200)
    expect((await askAccess(world, doctor.headers)).status).toBe(201)
    const secondRequestId = await onePendingRequestId(world)

    const declined = await answer(secondRequestId, world.patient.session, [])

    expect(declined.status).toBe(200)
    expect(((await declined.json()) as { status: string }).status).toBe('declined')
    const shared = await sharedRecordFor(world, doctor)
    expect(shared.request?.status).toBe('declined')
    expect(shared.establishments.map((row) => row.siteId)).toEqual([world.cabinet])
  })
})

describe('a workplace is confirmed by the account it names', () => {
  /** An establishment names the clinician as its staff; the clinician has answered nothing yet. */
  async function named(clinician: Account) {
    const siteId = await establishment('Clinique Est')
    const post = await facilityAccount(siteId, 'Physician')
    expect(
      await linkMembership(pool, siteId, { login: clinician.login, facilityUserId: post.userId }, STAFF),
    ).toEqual(LINKED)
    return { siteId, userId: post.userId, username: post.username }
  }

  async function account(session: string): Promise<EcosystemAccount> {
    const res = await accountDoor('GET', '/me', { session })
    expect(res.status).toBe(200)
    return (await res.json()) as EcosystemAccount
  }

  it('what patients opened to a clinician stays closed where the clinician has not confirmed working', async () => {
    const world = await patientOfTwoEstablishments()
    const doctor = await member(world.centre, 'Physician', 'Dr Moussa')
    await grantCabinet(world, doctor.login)
    const post = await named(doctor)
    const localPatient = await storePatient(post.siteId)
    expect(
      await linkPatient(
        pool,
        post.siteId,
        { login: world.patient.login, patientId: localPatient },
        STAFF,
      ),
    ).toEqual(LINKED)
    const readThere = () =>
      sharedRecord(pool, {
        siteId: post.siteId,
        facilityUserId: post.userId,
        patientId: localPatient,
        deviceId: randomUUID(),
      })

    const before = await readThere()
    expect((await confirmWorkplace(post.siteId, doctor.session)).status).toBe(200)
    const after = await readThere()

    expect(before).toEqual({
      clinicianLinked: false,
      patientLinked: false,
      establishments: [],
      request: null,
    })
    expect(after.establishments.map((row) => row.siteId)).toEqual([world.cabinet])
  })

  it('a workplace waits in the account, apart from the ones that are open, until it is confirmed', async () => {
    const doctor = await register('Dr Moussa')
    const post = await named(doctor)
    const place = { siteId: post.siteId, siteName: 'Clinique Est', role: 'Physician' }

    const waiting = await account(doctor.session)
    const enteredEarly = await enter(doctor.session, {
      siteId: post.siteId,
      password: PASSWORD,
      deviceId: randomUUID(),
    })
    await confirmWorkplace(post.siteId, doctor.session)
    const confirmed = await account(doctor.session)

    expect([waiting.memberships, waiting.invitations]).toEqual([[], [place]])
    expect(await codeOf(enteredEarly)).toBe('ecosystem.membership_required')
    expect([confirmed.memberships, confirmed.invitations]).toEqual([[place], []])
  })

  it('an open account session does not confirm a workplace without the password', async () => {
    const doctor = await register('Dr Moussa')
    const post = await named(doctor)

    const wrong = await confirmWorkplace(post.siteId, doctor.session, WRONG_PASSWORD)
    const none = await accountDoor('POST', `/memberships/${post.siteId}/confirm`, {
      session: doctor.session,
      body: {},
    })

    expect([wrong.status, await codeOf(wrong)]).toEqual([401, 'auth.invalid_credentials'])
    expect(none.status).toBe(400)
    expect((await account(doctor.session)).memberships).toEqual([])
    expect((await lockOf(doctor.login))?.failed).toBe(1)
  })

  it('an account confirms only a workplace that named it', async () => {
    const doctor = await register('Dr Moussa')
    const stranger = await register('Moussa Keita')
    const post = await named(doctor)

    const res = await confirmWorkplace(post.siteId, stranger.session)

    expect([res.status, await codeOf(res)]).toEqual([404, 'ecosystem.invitation_not_found'])
  })

  it('naming another login withdraws the first, which can no longer be confirmed', async () => {
    const mistyped = await register('Moussa Keita')
    const doctor = await register('Dr Moussa')
    const post = await named(mistyped)

    expect(
      await linkMembership(
        pool,
        post.siteId,
        { login: doctor.login, facilityUserId: post.userId },
        STAFF,
      ),
    ).toEqual(LINKED)

    expect((await confirmWorkplace(post.siteId, mistyped.session)).status).toBe(404)
    expect((await confirmWorkplace(post.siteId, doctor.session)).status).toBe(200)
  })

  it("refuses an account of the establishment that is already someone else's", async () => {
    const siteId = await establishment('Clinique Est')
    const doctor = await member(siteId, 'Physician', 'Dr Moussa')
    const other = await register('Dr Awa')

    const second = await linkMembership(
      pool,
      siteId,
      { login: other.login, facilityUserId: doctor.userId },
      STAFF,
    )

    expect(second).toEqual({ ok: false, code: 'ecosystem.membership_conflict' })
  })

  it('a workplace is declined before it is confirmed, and left after', async () => {
    const doctor = await register('Dr Moussa')
    const declined = await named(doctor)
    const left = await named(doctor)
    await confirmWorkplace(left.siteId, doctor.session)
    const leave = (siteId: string) =>
      accountDoor('DELETE', `/memberships/${siteId}`, { session: doctor.session })

    expect((await leave(declined.siteId)).status).toBe(200)
    expect((await leave(left.siteId)).status).toBe(200)

    const after = await account(doctor.session)
    expect([after.memberships, after.invitations]).toEqual([[], []])
    expect((await leave(left.siteId)).status).toBe(404)
  })

  it('the journal names the member of staff who made the link, then the person who answered', async () => {
    const doctor = await register('Dr Moussa')
    const post = await named(doctor)
    await confirmWorkplace(post.siteId, doctor.session)
    await accountDoor('DELETE', `/memberships/${post.siteId}`, { session: doctor.session })

    const { rows } = await pool.query(
      `SELECT action, user_id, target_id::text AS target_id FROM access_audit
        WHERE site_id = $1 AND action LIKE 'ecosystem.%membership' ORDER BY at`,
      [post.siteId],
    )
    expect(rows).toEqual([
      { action: 'ecosystem.link_membership', user_id: STAFF.userId, target_id: post.userId },
      { action: 'ecosystem.confirm_membership', user_id: doctor.personId, target_id: post.userId },
      { action: 'ecosystem.leave_membership', user_id: doctor.personId, target_id: post.userId },
    ])
  })

  it('the administrator at the desk links, and a password reset from there asks the person again', async () => {
    const siteId = await establishment('Clinique Est')
    const admin = await member(siteId, 'ItAdmin', 'Awa Coulibaly')
    const deviceId = randomUUID()
    const entered = await enter(admin.session, { siteId, password: PASSWORD, deviceId })
    const desk = (await entered.json()) as FacilityLoginResponse
    const atDesk = (path: string, body: unknown) =>
      createApp(pool).request(`/api/v1/facility${path}`, {
        method: 'POST',
        headers: syncAuthHeaders(desk.deviceToken, desk.personSession, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify(body),
      })
    const doctor = await register('Dr Moussa')
    const post = await facilityAccount(siteId, 'Physician')

    const linked = await atDesk('/ecosystem/membership', {
      login: doctor.login,
      facilityUserId: post.userId,
    })
    expect(linked.status).toBeLessThan(300)
    const { rows } = await pool.query(
      `SELECT user_id, device_id::text AS device_id FROM access_audit
        WHERE site_id = $1 AND action = 'ecosystem.link_membership' AND target_id::text = $2`,
      [siteId, post.userId],
    )
    expect(rows).toEqual([{ user_id: admin.userId, device_id: deviceId }])
    expect((await confirmWorkplace(siteId, doctor.session)).status).toBe(200)

    const reset = await atDesk('/users', {
      userId: post.userId,
      username: post.username,
      name: 'Dr Moussa',
      role: 'Physician',
      passwordHash: await hashPassword('Set-By-The-Desk-1!'),
    })
    expect(reset.status).toBe(200)
    expect((await account(doctor.session)).memberships).toEqual([])
  })

  it('a password somebody else sets asks the person to confirm again; their own change does not', async () => {
    const siteId = await establishment('Clinique Est')
    const doctor = await member(siteId, 'Physician', 'Dr Moussa')
    const write = async (password: string, bySelf: boolean) => {
      const passwordHash = await hashPassword(password)
      const save = () =>
        upsertFacilityUser(pool, siteId, {
          userId: doctor.userId,
          username: doctor.username,
          name: 'Dr Moussa',
          role: 'Physician',
          passwordHash,
          bySelf,
        })
      expect(await save()).toEqual({ ok: true })
      return save
    }
    const workplaces = async () => (await account(doctor.session)).memberships.length

    await write('Their-Own-Password-1!', true)
    expect(await workplaces()).toBe(1)
    const sameAgain = await write('Set-By-The-Desk-1!', false)
    expect(await workplaces()).toBe(0)
    await confirmWorkplace(siteId, doctor.session)
    // An administrator editing the name or the role sends the password as it stands.
    expect(await sameAgain()).toEqual({ ok: true })
    expect(await workplaces()).toBe(1)
  })
})

describe('account-password lockout', () => {
  it('locks the account password one wrong password past the free attempts', async () => {
    const account = await register('Lock Target')

    const free = await attemptsInTurn(LOGIN_FREE_ATTEMPTS, () => signIn(account.login, WRONG_PASSWORD))
    const afterFree = await lockOf(account.login)
    const locking = await attemptsInTurn(1, () => signIn(account.login, WRONG_PASSWORD))
    const afterLocking = await lockOf(account.login)

    expect(free).toEqual(Array(LOGIN_FREE_ATTEMPTS).fill(INVALID_CREDENTIALS))
    expect(afterFree).toEqual({ failed: LOGIN_FREE_ATTEMPTS, locked_until: null })
    expect(locking).toEqual([INVALID_CREDENTIALS])
    expect(afterLocking?.locked_until?.getTime()).toBeGreaterThan(Date.now())
  })

  it.each([
    { door: 'sign-in', attempt: (m: Account) => signIn(m.login, PASSWORD) },
    {
      door: 'establishment entry',
      attempt: (m: Account, site: string) =>
        enter(m.session, { siteId: site, password: PASSWORD, deviceId: randomUUID() }),
    },
    {
      door: 'account deletion',
      attempt: (m: Account) =>
        accountDoor('DELETE', '/me', { session: m.session, body: { password: PASSWORD } }),
    },
  ])('refuses the right password at $door while the account password is locked', async ({ attempt }) => {
    const site = await establishment('Centre Sud')
    const locked = await member(site, 'Physician', 'Lock Target')
    await lockOut(locked.login)

    const res = await attempt(locked, site)

    expect({ status: res.status, code: await codeOf(res) }).toEqual(INVALID_CREDENTIALS)
    expect((await lockOf(locked.login))?.locked_until?.getTime()).toBeGreaterThan(Date.now())
  })

  it('wrong passwords at entry count toward the same lock', async () => {
    const site = await establishment('Centre Sud')
    const doctor = await member(site, 'Physician', 'Lock Target')

    const attempts = await attemptsInTurn(LOGIN_FREE_ATTEMPTS + 1, () =>
      enter(doctor.session, { siteId: site, password: WRONG_PASSWORD, deviceId: randomUUID() }),
    )

    expect(attempts).toEqual(Array(LOGIN_FREE_ATTEMPTS + 1).fill(INVALID_CREDENTIALS))
    expect((await lockOf(doctor.login))?.locked_until?.getTime()).toBeGreaterThan(Date.now())
  })

  it('a right password without a membership neither counts as a failure nor clears the count', async () => {
    const site = await establishment('Centre Sud')
    const account = await register('Lock Target')
    await lockOut(account.login)
    await letLockRunOut(account.login)

    const res = await enter(account.session, {
      siteId: site,
      password: PASSWORD,
      deviceId: randomUUID(),
    })

    expect(res.status).toBe(403)
    expect(await codeOf(res)).toBe('ecosystem.membership_required')
    expect((await lockOf(account.login))?.failed).toBe(LOGIN_FREE_ATTEMPTS + 1)
  })

  it('a right password after the lock has run out signs in and clears the count', async () => {
    const account = await register('Lock Target')
    await lockOut(account.login)
    await letLockRunOut(account.login)

    const res = await signIn(account.login, PASSWORD)

    expect(res.status).toBe(200)
    expect(await lockOf(account.login)).toBeNull()
  })

  it('entering with the right password after the lock has run out clears the count', async () => {
    const site = await establishment('Centre Sud')
    const doctor = await member(site, 'Physician', 'Lock Target')
    await lockOut(doctor.login)
    await letLockRunOut(doctor.login)

    const res = await enter(doctor.session, { siteId: site, password: PASSWORD, deviceId: randomUUID() })

    expect(res.status).toBe(200)
    expect(await lockOf(doctor.login)).toBeNull()
  })
})

describe('linking a chart to an account', () => {
  it("refuses a chart already linked to another person's account, which stays linked to the first", async () => {
    const siteId = await establishment('Cabinet Lien')
    const patientId = await storePatient(siteId)
    const owner = await register('Amina Diarra')
    const stranger = await register('Moussa Keita')
    await linkPatient(pool, siteId, { login: owner.login, patientId }, STAFF)

    const second = await linkPatient(pool, siteId, { login: stranger.login, patientId }, STAFF)

    const { rows } = await pool.query<{ person_id: string }>(
      'SELECT person_id FROM patient_links WHERE site_id = $1 AND patient_id = $2',
      [siteId, patientId],
    )
    expect(second).toEqual({ ok: false, code: 'ecosystem.link_conflict' })
    expect(rows).toEqual([{ person_id: owner.personId }])
  })

  it('links nothing at a facility that did not buy the patient account', async () => {
    const siteId = await establishment('Hôpital Dossier')
    await pool.query(`UPDATE sites SET config = $2::jsonb WHERE id = $1`, [
      siteId,
      JSON.stringify({ moduleEntitlements: 'explicit', moduleFlags: { record: true } }),
    ])
    const patientId = await storePatient(siteId)
    const staff = await facilityAccount(siteId, 'Physician')
    const person = await register('Awa Coulibaly')

    const chart = await linkPatient(pool, siteId, { login: person.login, patientId }, STAFF)
    const member = await linkMembership(
      pool,
      siteId,
      { login: person.login, facilityUserId: staff.userId },
      STAFF,
    )

    expect(chart).toEqual({ ok: false, code: 'ecosystem.portal_closed' })
    expect(member).toEqual({ ok: false, code: 'ecosystem.portal_closed' })
    const { rows } = await pool.query(
      `SELECT 1 FROM patient_links WHERE site_id = $1
       UNION ALL SELECT 1 FROM person_memberships WHERE site_id = $1`,
      [siteId],
    )
    expect(rows).toEqual([])
  })
})
