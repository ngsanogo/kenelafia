import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type {
  AccountAppointmentsResponse,
  AccountProfile,
  AccountProfilesResponse,
  BookingRequest,
} from '@kenelafia/api-contract'
import { ACCOUNT_PROFILES_MAX, parseAccountProfile } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { ecosystemReadRateLimiter, ecosystemWriteRateLimiter } from '../runtime/rateLimit.js'
import { createPool, databaseUrl, runMigrations } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { bookableSiteConfig, seedBookableClinician, utcDayAt } from '../test/bookingFixture.js'
import { ECOSYSTEM_SESSION_HEADER, mintEcosystemSession } from './session.js'
import { createProfile } from './profiles.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

const HOLDER = { relationship: 'self', family: 'Diallo', given: 'Awa', phone: '+223 00 00 00 01' }
const CHILD = { relationship: 'child', family: 'Diallo', given: 'Fanta', birthDate: '2021-03-14' }

function parsedChild() {
  const parsed = parseAccountProfile(CHILD)
  if (!parsed.ok) throw new Error(`the test relative is refused on ${parsed.field}`)
  return parsed.value
}

describe('the people an account books for', () => {
  const pool = createPool()
  // A facility and an account of their own for each test: no test sees another's people.
  let siteId = ''
  let motiveId = ''
  let session = ''
  let holder = ''
  const doctor = randomUUID()

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  beforeEach(async () => {
    // Every request of a test comes from one address: the account door's pacing would refuse it.
    ecosystemWriteRateLimiter.reset()
    ecosystemReadRateLimiter.reset()
    siteId = `prof-${randomUUID().slice(0, 8)}`
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, 'Cabinet Proches', 'PRO', 'active', now(), $2::jsonb)`,
      [siteId, JSON.stringify(bookableSiteConfig())],
    )
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'awa', 'Dr Awa', 'Physician', '{}')`,
      [siteId, doctor],
    )
    motiveId = await seedBookableClinician(pool, siteId, doctor)
    ;({ id: holder, token: session } = await newAccount())
  })

  afterAll(async () => {
    await pool.end()
  })

  /** A registered account, and its session. */
  async function newAccount(): Promise<{ id: string; token: string }> {
    const id = randomUUID()
    await pool.query(
      `INSERT INTO persons (id, login, display_name, password_hash) VALUES ($1, $2, 'Awa', '{}')`,
      [id, `prof-${id.slice(0, 8)}`],
    )
    return { id, token: (await mintEcosystemSession(id)).token }
  }

  function call(method: string, path: string, body?: unknown, token: string | null = session) {
    return createApp(pool).request(`/api/v1/ecosystem${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { [ECOSYSTEM_SESSION_HEADER]: token } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  async function add(body: unknown, token = session): Promise<AccountProfile> {
    const res = await call('POST', '/profiles', body, token)
    expect(res.status, await res.clone().text()).toBe(201)
    return (await res.json()) as AccountProfile
  }

  async function people(token = session): Promise<AccountProfile[]> {
    const res = await call('GET', '/profiles', undefined, token)
    expect(res.status).toBe(200)
    return ((await res.json()) as AccountProfilesResponse).profiles
  }

  async function problemOf(res: Response): Promise<[number, string]> {
    return [res.status, ((await res.json()) as { code: string }).code]
  }

  async function book(
    start: string,
    extra: Partial<BookingRequest>,
    token: string | null = session,
  ): Promise<Response> {
    const request: BookingRequest = {
      motiveId,
      start,
      returning: true,
      smsReminders: false,
      identity: { family: 'Diallo', given: 'Fanta', phone: '+223 00 00 00 01', birthDate: '2021-03-14' },
      ...extra,
    }
    return createApp(pool).request(`/api/v1/book/${siteId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { [ECOSYSTEM_SESSION_HEADER]: token } : {}),
      },
      body: JSON.stringify(request),
    })
  }

  it('keeps the holder and the relatives, the holder first, and seals what identifies them', async () => {
    const child = await add(CHILD)
    const holder = await add(HOLDER)

    expect(await people()).toEqual([
      { id: holder.id, ...HOLDER },
      { id: child.id, ...CHILD },
    ])
    const { rows } = await pool.query<{ identity_enc: string }>(
      'SELECT identity_enc FROM person_profiles WHERE id = $1',
      [child.id],
    )
    expect(rows[0]?.identity_enc).toMatch(/^v1\.k\d+:/)
    expect(rows[0]?.identity_enc).not.toContain('Fanta')
  })

  it('refuses a second holder, a person past the last place, and a body it cannot read', async () => {
    await add(HOLDER)
    expect(await problemOf(await call('POST', '/profiles', HOLDER))).toEqual([
      409,
      'ecosystem.profile_exists',
    ])

    // Fill via service — HTTP write limiter would block a loop of ten.
    for (let i = 1; i < ACCOUNT_PROFILES_MAX; i++) {
      expect((await createProfile(pool, holder, parsedChild())).ok).toBe(true)
    }
    expect(await problemOf(await call('POST', '/profiles', CHILD))).toEqual([
      409,
      'ecosystem.profiles_full',
    ])

    const unreadable = await call('POST', '/profiles', { ...CHILD, birthDate: undefined })
    expect(unreadable.status).toBe(400)
    expect(await unreadable.json()).toMatchObject({ errors: [{ field: 'birthDate' }] })
    expect(await people()).toHaveLength(ACCOUNT_PROFILES_MAX)
  })

  it('changes and removes its own people only, and keeps one holder', async () => {
    const holder = await add(HOLDER)
    const child = await add(CHILD)
    const { token: stranger } = await newAccount()

    const renamed = { ...CHILD, given: 'Fatoumata' }
    expect(await problemOf(await call('PUT', `/profiles/${child.id}`, renamed, stranger))).toEqual([
      404,
      'ecosystem.profile_not_found',
    ])
    expect(await problemOf(await call('DELETE', `/profiles/${child.id}`, undefined, stranger))).toEqual([
      404,
      'ecosystem.profile_not_found',
    ])
    expect(await problemOf(await call('PUT', `/profiles/${child.id}`, HOLDER))).toEqual([
      409,
      'ecosystem.profile_exists',
    ])

    expect((await call('PUT', `/profiles/${child.id}`, renamed)).status).toBe(200)
    expect((await call('DELETE', `/profiles/${holder.id}`)).status).toBe(200)
    expect(await people()).toEqual([{ id: child.id, ...renamed }])
    expect(await people(stranger)).toEqual([])
    expect((await call('GET', '/profiles', undefined, null)).status).toBe(401)
  })

  it('lists a booking made for a relative under their name, and keeps it when they are removed', async () => {
    const child = await add(CHILD)
    const start = utcDayAt(2, '09:00')
    expect((await book(start, { profileId: child.id })).status).toBe(201)

    const listed = async () => {
      const res = await call('GET', '/appointments')
      return ((await res.json()) as AccountAppointmentsResponse).appointments
    }
    expect(await listed()).toEqual([expect.objectContaining({ start, forName: 'Fanta Diallo' })])

    expect((await call('DELETE', `/profiles/${child.id}`)).status).toBe(200)
    const [kept] = await listed()
    expect(kept).toMatchObject({ start })
    expect(kept).not.toHaveProperty('forName')
  })

  it('refuses a booking naming a person of another account, or with no account at all', async () => {
    const theirs = await add(CHILD, (await newAccount()).token)

    expect(await problemOf(await book(utcDayAt(2, '10:00'), { profileId: theirs.id }))).toEqual([
      404,
      'ecosystem.profile_not_found',
    ])
    expect(await problemOf(await book(utcDayAt(2, '10:30'), { profileId: theirs.id }, null))).toEqual([
      404,
      'ecosystem.profile_not_found',
    ])
    const { rows } = await pool.query('SELECT 1 FROM online_bookings WHERE site_id = $1', [siteId])
    expect(rows).toHaveLength(0)
  })
})
