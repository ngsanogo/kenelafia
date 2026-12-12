/**
 * The rotation walk covers every column the code seals.
 *
 * The runbook tells the operator to retire the previous secret once `rekey` exits 0. Any column the
 * code writes through `encryptField` / `encryptPayload` and the walk does not visit is then sealed
 * under a secret nobody holds: permanently unreadable, with the walk having reported success.
 *
 * Three oracles, from the source to the data:
 *
 * 1. Every call site of the two seal functions is listed below with the column it writes, the
 *    count per file must match, and every listed column must be one the walk names. A new sealed
 *    write fails here until someone says which column it lands in and adds that column to the walk.
 * 2. A booking taken through the real public route under one generation is still readable through
 *    the real staff listing after the walk, once the previous secret is gone.
 * 3. Every column of the database that holds an envelope — whoever wrote it — is a column the walk
 *    names, and every column listed below holds one. The file has a database of its own, so the
 *    scan first has every writer of a sealed column write through its own entry point (the push
 *    route, the public booking, both second-factor doors, a chart-access request, a webhook
 *    registration), then reads every text and JSONB column of the database.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import type { PushChangesRequest } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import {
  accountUsername,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
  TEST_AUTHOR,
  TEST_MAIN_USER,
} from '../sync/testHelpers.js'
import { bookableSiteConfig, seedBookableClinician, utcDayAt } from '../test/bookingFixture.js'
import { type PayloadKeyring, decryptField, encryptField, singleKeyring } from './payloadCrypto.js'
import {
  ACCOUNT_REKEYED_COLUMNS,
  IDENTITY_REKEYED_COLUMNS,
  SITE_REKEYED_COLUMNS,
  rekeyAccountPlane,
  rekeySite,
  rekeySiteIdentity,
} from './payloadRekey.js'
import { listStaffBookings, publicBook } from '../booking/service.js'
import { loadPatientIdentities, upsertPatientIdentity } from './identityVault.js'
import { linkMembership, linkPatient, requestChartAccess } from '../ecosystem/service.js'
import { ECOSYSTEM_CRYPTO_SITE, confirmPersonMfaSetup, startPersonMfaSetup } from '../ecosystem/mfa.js'
import { confirmOwnEnrollment, gateSecondFactor, startOwnEnrollment } from '../mfa/service.js'
import { totpCode } from '../mfa/totp.js'
import { createWebhook } from '../integrations/service.js'
import { planTest, siteSmsOf } from '../sms/outbox.js'
import { createProfile } from '../ecosystem/profiles.js'
import { completePlatformOperatorMfa, gatePlatformOperatorMfa } from '../platform/mfa.js'
import { hashPassword } from '@kenelafia/api-contract'

const SRC = fileURLToPath(new URL('..', import.meta.url))

/**
 * Every production call of `encryptField` / `encryptPayload`, by file, with the columns it writes.
 * Columns written by promoting a value already sealed (an MFA candidate becoming the active secret)
 * are listed with the file that seals the candidate.
 */
const SEALED_WRITES: Record<string, { calls: number; columns: readonly string[] }> = {
  'analytics/opsExtract.ts': { calls: 1, columns: ['access_audit.reason'] },
  // The synthetic seed writes care rows the way the push path does (the pipeline check's input).
  'analytics/seedSyntheticCli.ts': { calls: 1, columns: ['entities.payload'] },
  // The demo showcase publishes its facilities' agendas, motives and tariffs as a desk would push
  // them.
  'demo/demoShowcase.ts': { calls: 1, columns: ['entities.payload'] },
  'sync/apply/persist.ts': { calls: 1, columns: ['entities.payload'] },
  'sync/apply/ledger.ts': { calls: 1, columns: ['sync_review.payload'] },
  'sites/entityPurge.ts': { calls: 2, columns: ['entities.payload'] },
  'booking/service/book.ts': {
    calls: 2,
    columns: ['online_bookings.identity_enc', 'online_bookings.manage_token_enc'],
  },
  'sms/outbox/shared.ts': { calls: 1, columns: ['sms_messages.to_enc'] },
  'data/service.ts': { calls: 1, columns: ['access_audit.reason'] },
  'ecosystem/service/grants.ts': { calls: 1, columns: ['chart_access_requests.reason_enc'] },
  'ecosystem/profiles.ts': { calls: 1, columns: ['person_profiles.identity_enc'] },
  'ecosystem/mfa.ts': {
    calls: 1,
    columns: ['persons.totp_pending_secret_enc', 'persons.totp_secret_enc'],
  },
  'fhir/service.ts': { calls: 1, columns: ['access_audit.reason'] },
  // Sealed under the IDENTITY keyring, walked by the identity walk.
  'crypto/identityVault.ts': { calls: 1, columns: ['identity.patient_identity.payload'] },
  'integrations/service.ts': {
    calls: 2,
    columns: ['access_audit.reason', 'facility_webhooks.secret_enc'],
  },
  'mfa/service/challenge.ts': {
    calls: 1,
    columns: ['mfa_challenges.pending_secret_enc'],
  },
  'mfa/service/enrollment.ts': {
    calls: 1,
    columns: ['facility_users.totp_pending_secret_enc', 'facility_users.totp_secret_enc'],
  },
  // Candidate sealed into the challenge; promotion copies that envelope onto totp_secret_enc.
  'platform/mfa.ts': {
    calls: 1,
    columns: [
      'platform_operator_mfa_challenges.pending_secret_enc',
      'platform_operators.totp_secret_enc',
    ],
  },
  'omop/exportService.ts': { calls: 1, columns: ['access_audit.reason'] },
  'sync/service.ts': { calls: 1, columns: ['access_audit.reason'] },
}

/**
 * The walk itself re-seals what it reads: these files call the seal functions only on columns the
 * walk lists, by construction. They are excluded from the writer inventory, not from the guard.
 */
const REKEY_MODULES = new Set(['crypto/payloadRekey.ts', 'mfa/secretRekey.ts'])

/** Where the seal functions are defined, not called. */
const DEFINITIONS = new Set(['crypto/payloadCrypto.ts'])

/** `src/test/` holds the suites' own fixtures: they seal rows the way a push would, in no column. */
const TEST_SUPPORT = join(SRC, 'test')

function productionSources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (path === TEST_SUPPORT) continue
    if (statSync(path).isDirectory()) out.push(...productionSources(path))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(path)
  }
  return out
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function sealCalls(src: string): number {
  return [...stripComments(src).matchAll(/(?<!function )\b(?:encryptField|encryptPayload)\(/g)].length
}

/** Number of seal calls per production file that has any, keyed by its path under `src/`. */
function sealCallsByFile(): Map<string, number> {
  const calls = new Map<string, number>()
  for (const path of productionSources(SRC)) {
    const file = relative(SRC, path).split('\\').join('/')
    if (REKEY_MODULES.has(file) || DEFINITIONS.has(file)) continue
    const n = sealCalls(readFileSync(path, 'utf8'))
    if (n > 0) calls.set(file, n)
  }
  return calls
}

/** Every column some walk re-encrypts: the payload walks and the identity-keyring walk. */
const ALL_WALKED: readonly string[] = [
  ...SITE_REKEYED_COLUMNS,
  ...ACCOUNT_REKEYED_COLUMNS,
  ...IDENTITY_REKEYED_COLUMNS,
]

/** Every column the inventory says some production writer seals, sorted. */
const SEALED_COLUMNS: readonly string[] = [
  ...new Set(Object.values(SEALED_WRITES).flatMap((entry) => entry.columns)),
].sort()

describe('every sealed column is in the rotation walk (static)', () => {
  const calls = sealCallsByFile()

  it('finds the seal calls at all (a blind scan would pass on anything)', () => {
    expect(calls.get('booking/service/book.ts')).toBe(2)
    expect(sealCalls('const x = encryptField(k, s, v) // encryptPayload(\n')).toBe(1)
    expect(sealCalls('export function encryptField(keyring) {}')).toBe(0)
  })

  it('lists every file that seals a value, with its exact number of calls', () => {
    const found = Object.fromEntries([...calls].sort())
    const declared = Object.fromEntries(
      Object.entries(SEALED_WRITES)
        .map(([file, entry]) => [file, entry.calls] as const)
        .sort(),
    )
    // A new call site: name the column it writes in SEALED_WRITES and put that column in the walk.
    expect(found).toEqual(declared)
  })

  it.each(Object.entries(SEALED_WRITES))(
    '%s writes only columns the walk re-encrypts',
    (_file, entry) => {
      expect(ALL_WALKED).toEqual(expect.arrayContaining([...entry.columns]))
    },
  )

  it('names no column twice across the site, account and identity walks', () => {
    expect(new Set(ALL_WALKED).size).toBe(ALL_WALKED.length)
  })
})

const SECRET_G1 = 'coverage-rekey-generation-one-secret-32!!'
const SECRET_G2 = 'coverage-rekey-generation-two-secret-32!!'
const KEYRING_G2: PayloadKeyring = {
  current: { generation: 2, secret: SECRET_G2 },
  previous: new Map([[1, SECRET_G1]]),
}
/** Generation 2 alone: what the service holds once generation 1 is retired. */
const KEYRING_G2_ONLY: PayloadKeyring = { current: KEYRING_G2.current, previous: new Map() }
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

/** A text value in the `v1[.k<n>]:iv:ct:tag` field-envelope shape. */
const FIELD_ENVELOPE = String.raw`^v1(\.k[1-9][0-9]*)?:[A-Za-z0-9_-]+:[A-Za-z0-9_-]*:[A-Za-z0-9_-]+$`

let pool: pg.Pool
const harnessKeyring: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}

beforeAll(async () => {
  pool = await openTestPool()
  for (const key of ENV_KEYS) harnessKeyring[key] = process.env[key]
})

// A test that rotates the service's keyring hands the next one the harness keyring back.
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (harnessKeyring[key] === undefined) delete process.env[key]
    else process.env[key] = harnessKeyring[key]
  }
})

afterAll(async () => {
  await pool.end()
})

type Facility = Awaited<ReturnType<typeof seedSignedInSite>>
type WireChange = PushChangesRequest['changes'][number]

/**
 * A patient books the facility's physician online, under whatever keyring the service holds: the
 * facility opens its public page (verified, on a clock), offers one motive on the physician's
 * agenda, and the booking seals the patient's identity and its manage link.
 */
async function bookOnline(facility: Facility): Promise<void> {
  await pool.query(
    `UPDATE sites SET verified_at = now(), config = COALESCE(config, '{}'::jsonb) || $2::jsonb
      WHERE id = $1`,
    [facility.siteId, JSON.stringify(bookableSiteConfig())],
  )
  const motiveId = await seedBookableClinician(pool, facility.siteId, TEST_MAIN_USER)
  const booked = await publicBook(pool, facility.siteId, {
    motiveId,
    start: utcDayAt(1, '10:00'),
    returning: false,
    smsReminders: false,
    identity: { family: 'Rotation', given: 'Awa', phone: '+00 20 21 00 09' },
  })
  expect(booked.ok).toBe(true)
}

/** The facility's booking identities as stored: the envelopes the walk rewrites. */
async function storedBookingIdentities(facility: Facility): Promise<string[]> {
  const { rows } = await pool.query<{ identity_enc: string }>(
    'SELECT identity_enc FROM online_bookings WHERE site_id = $1 ORDER BY id',
    [facility.siteId],
  )
  return rows.map((row) => row.identity_enc)
}

/** A booking sealed under a generation no keyring holds; returns the envelope as stored. */
async function storeBookingUnderLostGeneration(facility: Facility): Promise<string> {
  const lost: PayloadKeyring = {
    current: {
      generation: 7,
      secret: singleKeyring('a-generation-nobody-holds-32chars!!').current.secret,
    },
    previous: new Map(),
  }
  const sealed = encryptField(lost, facility.siteId, '{"family":"Lost"}')!
  await withTenant(pool, facility.siteId, (c) =>
    c.query(
      `INSERT INTO online_bookings
         (id, site_id, practitioner_user_id, scheduled_start, scheduled_end, status, confirmation_code, identity_enc)
       VALUES ($1, $2, $3, '2099-01-05T08:00:00', '2099-01-05T08:15:00', 'cancelled', $4, $5)`,
      [
        randomUUID(),
        facility.siteId,
        TEST_MAIN_USER,
        `L${randomUUID().slice(0, 7).toUpperCase()}`,
        sealed,
      ],
    ),
  )
  return sealed
}

/** An account (`persons`), as registration leaves one. */
async function newPerson(): Promise<{ id: string; login: string }> {
  const id = randomUUID()
  const login = `rkc-${id.slice(0, 8)}`
  await pool.query(
    `INSERT INTO persons (id, login, display_name, password_hash) VALUES ($1, $2, 'Rekey', '{}')`,
    [id, login],
  )
  return { id, login }
}

/** A clinician's chart-access request whose motive was sealed under generation 1. */
async function storeAccessRequestUnderG1(facility: Facility, motive: string): Promise<string> {
  const patient = await newPerson()
  const clinician = await newPerson()
  const requestId = randomUUID()
  await pool.query(
    `INSERT INTO chart_access_requests (id, requester_person_id, patient_person_id, site_id, reason_enc)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      requestId,
      clinician.id,
      patient.id,
      facility.siteId,
      encryptField(singleKeyring(SECRET_G1), facility.siteId, motive),
    ],
  )
  return requestId
}

/** A patient's identity half written into the vault under identity generation 1. */
async function storeIdentityUnderG1(facility: Facility, patientId: string): Promise<void> {
  await withTenant(pool, facility.siteId, (c) =>
    upsertPatientIdentity(
      c,
      facility.siteId,
      patientId,
      { family: 'Vault', given: 'Ada' },
      singleKeyring(SECRET_G1),
    ),
  )
}

function walkSite(facility: Facility) {
  return withTenant(pool, facility.siteId, (c) => rekeySite(c, KEYRING_G2, facility.siteId))
}

function walkSiteIdentity(facility: Facility) {
  return withTenant(pool, facility.siteId, (c) => rekeySiteIdentity(c, KEYRING_G2, facility.siteId))
}

// ── The writers the scan drives, each through its own entry point ───────────────────────────────

/** Fixed-width HLCs (15:5) far in the past: adoptable, never parked as implausible. */
function hlcAt(tick: number): string {
  return `0000000000${String(100 + tick).padStart(5, '0')}:00001:dev-a`
}

/** A device's first `User` create for an author, which makes that author known to the facility. */
function userBootstrap(facility: Facility, authorId: string): WireChange {
  const hlc = hlcAt(1)
  return {
    changeId: randomUUID(),
    entityType: 'User',
    entityId: authorId,
    category: 'system',
    op: 'create',
    version: 1,
    baseVersion: null,
    hlc,
    deviceId: facility.deviceId,
    siteId: facility.siteId,
    authorId,
    wallClock: '2026-07-05T12:00:00Z',
    changedFields: ['name', 'role'],
    patch: {
      id: authorId,
      kind: 'User',
      siteId: facility.siteId,
      version: 1,
      updatedAtHlc: hlc,
      deletedAt: null,
      del: 0,
      // The name `seedSignedInSite` gave the author's account: the record repeats it.
      name: 'Physician',
      role: 'Physician',
      username: accountUsername(authorId),
    },
  }
}

function patientCreate(facility: Facility, authorId: string): WireChange {
  const patientId = randomUUID()
  const hlc = hlcAt(2)
  return {
    changeId: randomUUID(),
    entityType: 'Patient',
    entityId: patientId,
    category: 'demographic',
    op: 'create',
    version: 1,
    baseVersion: null,
    hlc,
    deviceId: facility.deviceId,
    siteId: facility.siteId,
    authorId,
    wallClock: '2026-07-05T12:00:00Z',
    // `family` and `given` are identity fields, so the vault gets the identity half;
    // `bloodGroup` stays in the clinical stub.
    changedFields: ['family', 'given', 'bloodGroup'],
    patch: {
      id: patientId,
      kind: 'Patient',
      siteId: facility.siteId,
      version: 1,
      updatedAtHlc: hlc,
      deletedAt: null,
      del: 0,
      family: 'Traoré',
      given: 'Aminata',
      bloodGroup: 'O',
    },
  }
}

async function push(facility: Facility, changes: WireChange[]): Promise<string[]> {
  const body: PushChangesRequest = { siteId: facility.siteId, deviceId: facility.deviceId, changes }
  const res = await createApp(pool).request('/api/v1/sync/push', {
    method: 'POST',
    headers: syncAuthHeaders(facility.token, facility.personSession, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify(body),
  })
  expect(res.status).toBe(200)
  return ((await res.json()) as { results: { outcome: string }[] }).results.map((r) => r.outcome)
}

/** The push route stores a patient: the clinical stub in `entities`, the identity half in the vault. */
async function pushPatient(facility: Facility): Promise<string> {
  const patient = patientCreate(facility, TEST_AUTHOR)
  const outcomes = await push(facility, [userBootstrap(facility, TEST_AUTHOR), patient])
  expect(outcomes).toEqual(['applied', 'applied'])
  return patient.entityId
}

/** A change from an author the facility has never seen is parked, sealed, in `sync_review`. */
async function pushFromUnknownAuthor(facility: Facility): Promise<void> {
  const outcomes = await push(facility, [patientCreate(facility, randomUUID())])
  expect(outcomes).toEqual(['review'])
}

/** A facility account confirms its authenticator: the candidate is promoted to the active secret. */
async function confirmFacilityAuthenticator(facility: Facility, userId: string): Promise<void> {
  const started = await startOwnEnrollment(pool, { siteId: facility.siteId, userId, proof: {} })
  expect(started.ok).toBe(true)
  const { totpSecret } = started as Extract<typeof started, { ok: true }>
  const confirmed = await confirmOwnEnrollment(pool, {
    siteId: facility.siteId,
    userId,
    deviceId: facility.deviceId,
    code: totpCode(totpSecret),
  })
  expect(confirmed.ok).toBe(true)
}

/** A facility account starts setting up an authenticator: the candidate stays pending. */
async function startFacilityAuthenticator(facility: Facility, userId: string): Promise<void> {
  const started = await startOwnEnrollment(pool, { siteId: facility.siteId, userId, proof: {} })
  expect(started.ok).toBe(true)
}

/** Sign-in on a facility that requires the factor, by a person without one: an enrolment ticket. */
async function openFacilityEnrolmentTicket(facility: Facility, userId: string): Promise<void> {
  const gate = await gateSecondFactor(pool, {
    siteId: facility.siteId,
    user: { userId, name: 'Dr Rekey', username: `rekey-${userId.slice(0, 8)}`, role: 'Physician' },
    deviceId: facility.deviceId,
    siteEnabled: true,
    mandatory: true,
    door: 'facility',
  })
  expect(gate).toMatchObject({ ok: false, code: 'auth.mfa_enrollment_required' })
}

/** A patient account confirms its authenticator: the candidate is promoted to the active secret. */
async function confirmAccountAuthenticator(personId: string): Promise<void> {
  const started = await startPersonMfaSetup(pool, personId)
  expect(started.ok).toBe(true)
  const { body } = started as Extract<typeof started, { ok: true }>
  const confirmed = await confirmPersonMfaSetup(pool, personId, totpCode(body.totpSecret))
  expect(confirmed.ok).toBe(true)
}

/** A patient account starts setting up an authenticator: the candidate stays pending. */
async function startAccountAuthenticator(personId: string): Promise<void> {
  const started = await startPersonMfaSetup(pool, personId)
  expect(started.ok).toBe(true)
}

/** Force MFA required for platform helpers — vitest.setup may leave the demo switch off. */
async function withPlatformMfaRequired<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.PLATFORM_OPERATOR_MFA_REQUIRED
  process.env.PLATFORM_OPERATOR_MFA_REQUIRED = 'true'
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete process.env.PLATFORM_OPERATOR_MFA_REQUIRED
    else process.env.PLATFORM_OPERATOR_MFA_REQUIRED = prev
  }
}

/** Platform operator confirms its authenticator: the challenge candidate is promoted. */
async function confirmPlatformAuthenticator(): Promise<void> {
  await withPlatformMfaRequired(async () => {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM platform_operators WHERE LOWER(username) = 'platform' LIMIT 1`,
    )
    const operatorId = rows[0]?.id
    expect(operatorId).toBeTruthy()
    await pool.query(
      `UPDATE platform_operators
          SET totp_secret_enc = NULL, totp_enrolled_at = NULL, totp_last_counter = NULL,
              totp_pending_secret_enc = NULL, totp_pending_at = NULL
        WHERE id = $1`,
      [operatorId],
    )
    await pool.query(`DELETE FROM platform_operator_mfa_challenges WHERE operator_id = $1`, [operatorId])
    const gate = await gatePlatformOperatorMfa(pool, operatorId)
    expect(gate.ok).toBe(false)
    if (gate.ok) return
    expect(gate.code).toBe('auth.mfa_enrollment_required')
    expect(gate.mfaTicket).toBeTruthy()
    expect(gate.totpSecret).toBeTruthy()
    const ticket = gate.mfaTicket as string
    const secret = gate.totpSecret as string
    const done = await completePlatformOperatorMfa(pool, {
      ticket,
      code: totpCode(secret),
    })
    expect(done.ok).toBe(true)
  })
}

/** A second operator starts enrolment and leaves the challenge open (pending envelope present). */
async function startPlatformAuthenticator(): Promise<void> {
  await withPlatformMfaRequired(async () => {
    const operatorId = randomUUID()
    await pool.query(
      `INSERT INTO platform_operators (id, username, password_hash)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (username) DO NOTHING`,
      [
        operatorId,
        `rekey-op-${operatorId.slice(0, 8)}`,
        JSON.stringify(await hashPassword('RekeyPlatformOp2026!xx')),
      ],
    )
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM platform_operators WHERE username = $1`,
      [`rekey-op-${operatorId.slice(0, 8)}`],
    )
    const id = rows[0]?.id ?? operatorId
    await pool.query(
      `UPDATE platform_operators
          SET totp_secret_enc = NULL, totp_enrolled_at = NULL, totp_last_counter = NULL,
              totp_pending_secret_enc = NULL, totp_pending_at = NULL
        WHERE id = $1`,
      [id],
    )
    await pool.query(`DELETE FROM platform_operator_mfa_challenges WHERE operator_id = $1`, [id])
    const gate = await gatePlatformOperatorMfa(pool, id)
    expect(gate).toMatchObject({ ok: false, code: 'auth.mfa_enrollment_required' })
  })
}

/** A clinician of the facility asks a linked patient to open the patient's other charts. */
async function askForChartAccess(facility: Facility, patientId: string): Promise<void> {
  const clinician = await newPerson()
  const patient = await newPerson()
  const desk = { userId: TEST_MAIN_USER, deviceId: facility.deviceId }
  const member = await linkMembership(
    pool,
    facility.siteId,
    { login: clinician.login, facilityUserId: TEST_MAIN_USER },
    desk,
  )
  await pool.query(`UPDATE person_memberships SET status = 'active' WHERE site_id = $1`, [
    facility.siteId,
  ])
  const linked = await linkPatient(pool, facility.siteId, { login: patient.login, patientId }, desk)
  const asked = await requestChartAccess(pool, {
    siteId: facility.siteId,
    facilityUserId: TEST_MAIN_USER,
    patientId,
    deviceId: facility.deviceId,
    reason: 'second opinion',
  })
  expect([member.ok, linked.ok, asked.ok]).toEqual([true, true, true])
}

/**
 * An administrator registers a webhook: its secret, and the journal note of the act. The receiver's
 * name resolves through a stub (the DNS boundary), and the webhook listens to an event nothing in
 * this file emits, so no delivery is ever attempted.
 */
async function registerWebhook(facility: Facility): Promise<void> {
  const created = await createWebhook(
    pool,
    facility.siteId,
    { url: 'https://hooks.receiver.example/kenelafia', events: ['subject.erased'] },
    { userId: TEST_MAIN_USER, deviceId: facility.deviceId },
    async () => [{ address: '93.184.215.14', family: 4 }],
  )
  expect(created.ok).toBe(true)
}

/** An administrator texts a test message: the journal keeps the number, sealed. */
/** An account keeps a relative it books for, the way `/ecosystem/profiles` does. */
async function keepARelative(personId: string): Promise<void> {
  const kept = await createProfile(pool, personId, {
    relationship: 'child',
    family: 'Inventory',
    given: 'Ada',
    birthDate: '2021-03-14',
  })
  expect(kept.ok).toBe(true)
}

async function textATestMessage(facility: Facility): Promise<void> {
  const site = siteSmsOf({
    id: facility.siteId,
    name: 'CSCOM Test',
    config: {
      timeZone: 'UTC',
      sms: { enabled: true, leadHours: [24], confirmation: 'RDV {date}', reminder: 'Rappel {date}' },
    },
  })
  if (!site) throw new Error('the test facility does not send messages')
  const planned = await withTenant(pool, facility.siteId, (client) =>
    planTest(client, site, '+00 20 21 00 09'),
  )
  expect(planned).not.toBeNull()
}

/**
 * Every text or JSONB column of the database that holds at least one envelope, named as the walks
 * name columns, sorted; `examined` says how many columns were read, so a blind scan shows.
 */
async function columnsHoldingAnEnvelope(): Promise<{ examined: number; holding: string[] }> {
  const { rows: columns } = await pool.query<{
    schema: string
    table: string
    column: string
    type: string
  }>(
    `SELECT c.table_schema AS schema, c.table_name AS table, c.column_name AS column, c.data_type AS type
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE t.table_type = 'BASE TABLE'
        AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
        AND c.data_type IN ('text', 'character varying', 'jsonb')`,
  )
  const holding: string[] = []
  for (const col of columns) {
    const ident = `"${col.schema}"."${col.table}"`
    const field = `"${col.column}"`
    const predicate =
      col.type === 'jsonb'
        ? `jsonb_typeof(${field}) = 'object' AND ${field} ? '_serverEnc'`
        : `${field} ~ $1`
    const { rows } = await pool.query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM ${ident} WHERE ${predicate}) AS found`,
      col.type === 'jsonb' ? [] : [FIELD_ENVELOPE],
    )
    // `public` columns are named `table.column`, as the walks name them; any other schema is
    // named in full, so a sealed table outside `public` cannot hide behind a same-named one.
    const name =
      col.schema === 'public' ? `${col.table}.${col.column}` : `${col.schema}.${col.table}.${col.column}`
    if (rows[0].found) holding.push(name)
  }
  return { examined: columns.length, holding: holding.sort() }
}

describe('every sealed column is in the rotation walk (PostgreSQL)', () => {
  it('keeps an online booking readable by the desk once the previous secret is retired', async () => {
    const facility = await seedSignedInSite(pool)
    useKeyring(1, '')
    await bookOnline(facility)
    const sealedBefore = await storedBookingIdentities(facility)

    // Rotate: the service writes generation 2 and still reads 1; the walk converts.
    useKeyring(2, `1:${SECRET_G1}`)
    const report = await walkSite(facility)
    // Retire generation 1. The desk still sees who booked — the failure this walk step closes.
    useKeyring(2, '')
    const listed = await listStaffBookings(pool, facility.siteId, randomUUID())

    expect(sealedBefore).toEqual([expect.stringMatching(/^v1\.k1:/)])
    // The booking's identity and its manage-link token, and the motive and agenda it was booked from.
    expect(report).toEqual({ converted: 4, alreadyCurrent: 0, unreadable: 0 })
    expect(listed.map((booking) => booking.identity.family)).toEqual(['Rotation'])
  })

  it('leaves a booking already on the current generation untouched on a second walk', async () => {
    const facility = await seedSignedInSite(pool)
    useKeyring(1, '')
    await bookOnline(facility)
    await walkSite(facility)
    const sealedAfterFirstWalk = await storedBookingIdentities(facility)

    const again = await walkSite(facility)
    const sealedAfterSecondWalk = await storedBookingIdentities(facility)

    expect(sealedAfterFirstWalk).toEqual([expect.stringMatching(/^v1\.k2:/)])
    // The motive and the agenda the booking was made from are found current too.
    expect(again).toEqual({ converted: 0, alreadyCurrent: 2, unreadable: 0 })
    expect(sealedAfterSecondWalk).toEqual(sealedAfterFirstWalk)
  })

  it('counts a booking sealed under a generation nobody holds, and leaves it as it was', async () => {
    const facility = await seedSignedInSite(pool)
    const lost = await storeBookingUnderLostGeneration(facility)

    const report = await walkSite(facility)
    const stored = await storedBookingIdentities(facility)

    expect(report).toEqual({ converted: 0, alreadyCurrent: 0, unreadable: 1 })
    expect(stored).toEqual([lost])
  })

  it('re-encrypts an access-request motive on the account plane, under its own site', async () => {
    const facility = await seedSignedInSite(pool)
    const requestId = await storeAccessRequestUnderG1(facility, 'second opinion')

    // The account plane is walked across the whole database; rows another test sealed under a
    // secret this keyring does not hold are counted unreadable there, never rewritten. What this
    // test owns is its own row.
    await rekeyAccountPlane(pool, KEYRING_G2)
    const { rows } = await pool.query<{ reason_enc: string }>(
      'SELECT reason_enc FROM chart_access_requests WHERE id = $1',
      [requestId],
    )

    expect(rows[0].reason_enc).toMatch(/^v1\.k2:/)
    expect(decryptField(KEYRING_G2_ONLY, facility.siteId, rows[0].reason_enc)).toBe('second opinion')
  })

  it('re-encrypts the people an account books for, under the account plane', async () => {
    const holder = await newPerson()
    const profileId = randomUUID()
    const child = JSON.stringify({ family: 'Rekey', given: 'Fanta', birthDate: '2021-03-14' })
    await pool.query(
      `INSERT INTO person_profiles (id, person_id, relationship, identity_enc) VALUES ($1, $2, 'child', $3)`,
      [profileId, holder.id, encryptField(singleKeyring(SECRET_G1), ECOSYSTEM_CRYPTO_SITE, child)],
    )

    await rekeyAccountPlane(pool, KEYRING_G2)
    const { rows } = await pool.query<{ identity_enc: string }>(
      'SELECT identity_enc FROM person_profiles WHERE id = $1',
      [profileId],
    )

    expect(rows[0].identity_enc).toMatch(/^v1\.k2:/)
    expect(decryptField(KEYRING_G2_ONLY, ECOSYSTEM_CRYPTO_SITE, rows[0].identity_enc)).toBe(child)
  })

  it('keeps an identity-vault row readable once the previous identity secret is retired', async () => {
    const facility = await seedSignedInSite(pool)
    const patientId = randomUUID()
    await storeIdentityUnderG1(facility, patientId)

    const report = await walkSiteIdentity(facility)
    // Generation 1 retired: only the walk's rewrite makes the name readable now.
    const read = await withTenant(pool, facility.siteId, (c) =>
      loadPatientIdentities(c, facility.siteId, [patientId], KEYRING_G2_ONLY),
    )

    expect(report).toEqual({ converted: 1, alreadyCurrent: 0, unreadable: 0 })
    expect(read.get(patientId)).toEqual({ family: 'Vault', given: 'Ada' })
  })

  it('leaves an identity-vault row already on the current generation untouched on a second walk', async () => {
    const facility = await seedSignedInSite(pool)
    await storeIdentityUnderG1(facility, randomUUID())
    await walkSiteIdentity(facility)

    const again = await walkSiteIdentity(facility)

    expect(again).toEqual({ converted: 0, alreadyCurrent: 1, unreadable: 0 })
  })

  it('finds an envelope in every column the inventory declares, and in none the walk does not name', async () => {
    // One facility where every writer of a sealed column has written. A column added to
    // SEALED_WRITES needs its writer called here too, or the equality below fails.
    const facility = await seedSignedInSite(pool)
    const patientId = await pushPatient(facility)
    await pushFromUnknownAuthor(facility)
    await bookOnline(facility)
    await confirmFacilityAuthenticator(facility, TEST_MAIN_USER)
    await startFacilityAuthenticator(facility, TEST_AUTHOR)
    await openFacilityEnrolmentTicket(facility, TEST_AUTHOR)
    await confirmAccountAuthenticator((await newPerson()).id)
    await startAccountAuthenticator((await newPerson()).id)
    await confirmPlatformAuthenticator()
    await startPlatformAuthenticator()
    await askForChartAccess(facility, patientId)
    await registerWebhook(facility)
    await textATestMessage(facility)
    await keepARelative((await newPerson()).id)

    const scan = await columnsHoldingAnEnvelope()

    expect(scan.examined).toBeGreaterThan(50)
    expect(scan.holding).toEqual(SEALED_COLUMNS)
    expect(ALL_WALKED).toEqual(expect.arrayContaining(scan.holding))
  })
})
