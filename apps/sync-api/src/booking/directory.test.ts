import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addMinutes, type DirectoryResponse, type PublicBookingCatalog } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { createPool, databaseUrl, runMigrations } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { storeAgenda, storeIndexedAppointment, storeMotive } from '../test/bookingFixture.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

/** A policy as `parseBookingPolicy` reads it: every field present. */
function policy(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    horizonDays: 14,
    minLeadMinutes: 0,
    cancelCutoffHours: 2,
    directoryListed: true,
    paymentMethods: ['cash'],
    languages: ['fr'],
    ...overrides,
  }
}

describe('the public directory and a facility’s public page', () => {
  const pool = createPool()
  // A city no other suite names, so the shared test database's own facilities never answer.
  const tag = randomUUID().slice(0, 6)
  const segou = `Ségou-${tag}`
  const sites = {
    pediatrics: `dir-ped-${tag}`,
    general: `dir-gen-${tag}`,
    unlisted: `dir-unl-${tag}`,
    unverified: `dir-unv-${tag}`,
    closed: `dir-clo-${tag}`,
  }
  const clinicianOf = new Map(Object.values(sites).map((id) => [id, randomUUID()]))

  async function insertSite(
    id: string,
    name: string,
    config: Record<string, unknown>,
    verified = true,
  ): Promise<void> {
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, verified_at, config)
       VALUES ($1, $2, 'DIR', 'active', ${verified ? 'now()' : 'NULL'}, $3::jsonb)`,
      [id, name, JSON.stringify({ timeZone: 'UTC', ...config })],
    )
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'doc', 'Dr Doc', 'Physician', '{}')`,
      [id, clinicianOf.get(id)],
    )
  }

  async function search(query: string): Promise<DirectoryResponse> {
    const res = await createApp(pool).request(`/api/v1/directory${query}`)
    expect(res.status).toBe(200)
    return (await res.json()) as DirectoryResponse
  }

  const ids = (answer: DirectoryResponse) => answer.entries.map((e) => e.siteId)

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    await requireDatabase(pool)
    await runMigrations(pool)
    await insertSite(sites.pediatrics, 'Cabinet Enfants', {
      city: segou,
      address: '2 Rue du Fleuve',
      booking: policy({ paymentMethods: ['cash', 'mobile-money'], languages: ['fr', 'bm'] }),
    })
    await insertSite(sites.general, 'Cabinet Général', { city: `Bamako-${tag}`, booking: policy() })
    await insertSite(sites.unlisted, 'Cabinet Discret', {
      city: segou,
      booking: policy({ directoryListed: false }),
    })
    await insertSite(sites.unverified, 'Cabinet Nouveau', { city: segou, booking: policy() }, false)
    await insertSite(sites.closed, 'Cabinet Fermé', {
      city: segou,
      booking: policy({ enabled: false }),
    })
    for (const siteId of Object.values(sites)) {
      const clinician = clinicianOf.get(siteId) ?? ''
      await storeMotive(pool, siteId, randomUUID(), { practitionerIds: [clinician] })
      await storeAgenda(pool, siteId, clinician, {
        specialty: siteId === sites.pediatrics ? 'pediatrics' : 'general-practice',
      })
    }
  })

  afterAll(async () => {
    const extras = [`dir-out-${tag}`, `dir-only-${tag}`, `dir-geo-${tag}`, `dir-nogeo-${tag}`]
    for (const siteId of [...Object.values(sites), ...extras]) {
      for (const table of ['agenda_index', 'entities', 'facility_users']) {
        await pool.query(`DELETE FROM ${table} WHERE site_id = $1`, [siteId])
      }
      await pool.query('DELETE FROM sites WHERE id = $1', [siteId])
    }
    await pool.end()
  })

  it('lists only the verified facilities that take bookings and chose to appear', async () => {
    const answer = await search(`?city=${encodeURIComponent(`segou ${tag}`)}`)
    expect(ids(answer)).toEqual([sites.pediatrics])
    expect(answer.truncated).toBe(false)
    expect(answer.entries[0]).toMatchObject({
      siteName: 'Cabinet Enfants',
      city: segou,
      address: '2 Rue du Fleuve',
      specialties: ['pediatrics'],
      paymentMethods: ['cash', 'mobile-money'],
      languages: ['fr', 'bm'],
    })
    expect(answer.entries[0]?.firstOpening).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/)
  })

  it('offers the cities of the listed facilities only, one each', async () => {
    // Ségou holds four facilities, but only one is listed, verified and open: it counts once,
    // like Bamako; an unlisted, unverified or closed facility puts no city on the home.
    clinicianOf.set(`dir-only-${tag}`, randomUUID())
    await insertSite(`dir-only-${tag}`, 'Cabinet Seul', {
      city: `Nara-${tag}`,
      booking: policy({ directoryListed: false }),
    })
    const res = await createApp(pool).request('/api/v1/directory/cities')
    expect(res.status).toBe(200)
    const { cities } = (await res.json()) as { cities: string[] }
    expect(cities).toEqual(expect.arrayContaining([segou, `Bamako-${tag}`]))
    expect(cities.filter((c) => c === segou)).toHaveLength(1)
    expect(cities).not.toContain(`Nara-${tag}`)
  })

  it('searches by specialty, alone or with a city', async () => {
    const pediatrics = ids(await search('?specialty=pediatrics'))
    expect(pediatrics).toContain(sites.pediatrics)
    expect(pediatrics).not.toContain(sites.general)
    expect(ids(await search(`?city=Bamako-${tag}&specialty=pediatrics`))).toEqual([])
    expect(ids(await search(`?city=Bamako-${tag}&specialty=general-practice`))).toEqual([sites.general])
  })

  it('drops a facility the moment it leaves the directory, whatever was read before', async () => {
    // A facility of its own: leaving the directory must not take another test's facility with it.
    const leaving = `dir-out-${tag}`
    clinicianOf.set(leaving, randomUUID())
    await insertSite(leaving, 'Cabinet Sortant', { city: `Kita-${tag}`, booking: policy() })
    await storeMotive(pool, leaving, randomUUID(), { practitionerIds: [clinicianOf.get(leaving) ?? ''] })
    await storeAgenda(pool, leaving, clinicianOf.get(leaving) ?? '')

    expect(ids(await search(`?city=Kita-${tag}`))).toEqual([leaving])
    await pool.query(
      `UPDATE sites SET config = jsonb_set(config, '{booking,directoryListed}', 'false') WHERE id = $1`,
      [leaving],
    )
    expect(ids(await search(`?city=Kita-${tag}`))).toEqual([])
  })

  it('refuses a specialty it does not know', async () => {
    const res = await createApp(pool).request('/api/v1/directory?specialty=astrology')
    expect(res.status).toBe(400)
  })

  it('keeps a facility inside a map box and drops one without coordinates', async () => {
    const withPoint = `dir-geo-${tag}`
    const noPoint = `dir-nogeo-${tag}`
    clinicianOf.set(withPoint, randomUUID())
    clinicianOf.set(noPoint, randomUUID())
    await insertSite(withPoint, 'Cabinet Carte', {
      city: `Gao-${tag}`,
      latitude: 16.27,
      longitude: -0.04,
      booking: policy(),
    })
    await insertSite(noPoint, 'Cabinet Sans Point', {
      city: `Gao-${tag}`,
      booking: policy(),
    })
    for (const siteId of [withPoint, noPoint]) {
      await storeMotive(pool, siteId, randomUUID(), { practitionerIds: [clinicianOf.get(siteId) ?? ''] })
      await storeAgenda(pool, siteId, clinicianOf.get(siteId) ?? '')
    }
    const inBox = await search('?north=17&south=15&east=1&west=-1')
    expect(ids(inBox)).toContain(withPoint)
    expect(ids(inBox)).not.toContain(noPoint)
    expect(inBox.entries.find((e) => e.siteId === withPoint)).toMatchObject({
      latitude: 16.27,
      longitude: -0.04,
    })
    expect(ids(await search('?north=10&south=8&east=1&west=-1'))).not.toContain(withPoint)
    expect((await createApp(pool).request('/api/v1/directory?north=17&south=15')).status).toBe(400)
  })

  it('gives the public page the opening hours and the first free time, which a taken slot moves', async () => {
    const read = async () => {
      const res = await createApp(pool).request(`/api/v1/book/${sites.pediatrics}`)
      expect(res.status).toBe(200)
      return (await res.json()) as PublicBookingCatalog
    }
    const before = await read()
    expect(before.openingHours).toHaveLength(7)
    expect(before.openingHours[0]).toEqual({ weekday: 1, ranges: [{ start: '08:00', end: '18:00' }] })
    const first = before.firstOpening ?? ''
    expect(first).not.toBe('')

    await storeIndexedAppointment(pool, sites.pediatrics, randomUUID(), {
      practitionerId: clinicianOf.get(sites.pediatrics),
      scheduledStart: first,
      scheduledEnd: addMinutes(first, 30),
      status: 'booked',
    })
    const after = await read()
    expect(after.firstOpening).not.toBeNull()
    expect((after.firstOpening ?? '') > first).toBe(true)
  })

  it('gives a facility that closed booking no first free time', async () => {
    const res = await createApp(pool).request(`/api/v1/book/${sites.closed}`)
    const catalog = (await res.json()) as PublicBookingCatalog
    expect(catalog.bookingEnabled).toBe(false)
    expect(catalog.firstOpening).toBeNull()
  })
})
