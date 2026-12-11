import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { bootSyncApiFixture } from '../sync/testHelpers.js'
import { ensureDemoFacility, readDemoFacilitySpec } from './demoFacility.js'
import { DEMO_SHOWCASE, ensureDemoShowcase } from './demoShowcase.js'

const DEMO_ENV = {
  SYNC_ACCEPT_DEMO_SECRETS: 'true',
  CORS_ORIGIN: 'http://kenelafia.localhost,http://demo.kenelafia.localhost',
  DEMO_FACILITY_NAME: 'Cabinet Médical Kalaban',
  DEMO_FACILITY_CODE_PREFIX: 'CDB',
  DEMO_FACILITY_TIME_ZONE: 'Africa/Abidjan',
  DEMO_FACILITY_CITY: 'Bamako',
  DEMO_FACILITY_ADDRESS: '1 Avenue de la Clinique, Hamdallaye',
  DEMO_FACILITY_PHONE: '+223 00 21 00 01',
  DEMO_FACILITY_ADMIN_NAME: 'Dr Administrateur',
  DEMO_FACILITY_ADMIN_PASSWORD: 'DemoClinic2024!',
}

describe('readDemoFacilitySpec', () => {
  it('runs no demo facility when none is named', () => {
    expect(readDemoFacilitySpec({ ...DEMO_ENV })).toBeNull()
  })

  it('refuses to start a demo facility outside the local demo', () => {
    expect(() =>
      readDemoFacilitySpec({
        ...DEMO_ENV,
        CORS_ORIGIN: 'https://clinic.example.org',
        DEMO_FACILITY_ID: 'demo-cdb',
        DEMO_FACILITY_ADMIN_USERNAME: 'admin',
      }),
    ).toThrow('DEMO_FACILITY_ID is accepted only by the local demo')
  })

  it('refuses a half-described facility and an unknown zone', () => {
    expect(() =>
      readDemoFacilitySpec({
        ...DEMO_ENV,
        DEMO_FACILITY_ID: 'demo-cdb',
        DEMO_FACILITY_ADMIN_USERNAME: '',
      }),
    ).toThrow('DEMO_FACILITY_ADMIN_USERNAME must be set')
    expect(() =>
      readDemoFacilitySpec({
        ...DEMO_ENV,
        DEMO_FACILITY_ID: 'demo-cdb',
        DEMO_FACILITY_ADMIN_USERNAME: 'admin',
        DEMO_FACILITY_TIME_ZONE: 'Africa/Atlantis',
      }),
    ).toThrow('DEMO_FACILITY_TIME_ZONE is not an IANA zone.')
  })
})

describe('the demo showcase (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const demoSite = 'demo-showcase-test'

  beforeAll(async () => {
    pool = (await bootSyncApiFixture({ siteId: demoSite, deviceId: randomUUID() })).pool
    // A listing an older demo provisioned and no longer names, still in the directory.
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status, provisioned_at, config, verified_at)
       VALUES ('demo-ancienne-fiche', 'Centre de santé Ancienne Fiche', 'AFI', 'active', now(),
               '{"booking":{"enabled":true,"directoryListed":true}}'::jsonb, now())
       ON CONFLICT (id) DO NOTHING`,
    )
  })
  afterAll(async () => {
    await pool.end()
  })

  it('makes every showcase facility bookable, priced and on the map, and unlists older listings', async () => {
    await ensureDemoShowcase(pool, demoSite)
    // Twice: a later boot finds what the first wrote instead of duplicating it.
    await ensureDemoShowcase(pool, demoSite)

    const catalogue = await createApp(pool).request('/api/v1/book/demo-flamboyants')
    expect(catalogue.status).toBe(200)
    const body = (await catalogue.json()) as {
      motives: { label: string; priceXof?: number; clinicianIds: string[] }[]
      clinicians: { name: string; specialty?: string }[]
    }
    expect(body.clinicians.map((c) => c.name)).toEqual(['Dr Awa Sangaré', 'Dr Ibrahim Maïga'])
    expect(body.motives.find((m) => m.label === 'Consultation')).toMatchObject({ priceXof: 5000 })
    expect(body.motives.find((m) => m.label === 'Consultation')?.clinicianIds).toHaveLength(2)

    const users = await withTenant(pool, 'demo-flamboyants', (client) =>
      client.query('SELECT 1 FROM facility_users WHERE site_id = $1', ['demo-flamboyants']),
    )
    expect(users.rowCount).toBe(2)

    const directory = await createApp(pool).request('/api/v1/directory?city=Bamako')
    const listed = (await directory.json()) as {
      entries: { siteId: string; firstOpening: string | null; latitude?: number }[]
    }
    const ids = listed.entries.map((e) => e.siteId)
    expect(ids).toEqual(expect.arrayContaining(['demo-flamboyants', 'demo-nyeta', 'demo-espoir']))
    expect(ids).not.toContain('demo-ancienne-fiche')
    const flamboyants = listed.entries.find((e) => e.siteId === 'demo-flamboyants')
    expect(flamboyants?.firstOpening).not.toBeNull()
    expect(flamboyants?.latitude).toBeCloseTo(12.6262, 3)
  })

  it('names no real institution and gives each facility the clock of its own city', () => {
    for (const facility of DEMO_SHOWCASE) {
      expect(facility.name).not.toMatch(/CHU|Hôpital|Pharmacie|Laboratoire|Optique/)
      expect(facility.timeZone.startsWith('Africa/')).toBe(true)
      expect(facility.clinicians.length).toBeGreaterThan(0)
      expect(facility.motives.length).toBeGreaterThan(0)
    }
    expect(new Set(DEMO_SHOWCASE.map((f) => f.siteId)).size).toBe(DEMO_SHOWCASE.length)
  })
})

describe('ensureDemoFacility (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const fixtureSite = `test-site-demo-${randomUUID().slice(0, 8)}`
  const demoSite = `test-site-demofac-${randomUUID().slice(0, 8)}`
  const adminUsername = `demo-admin-${randomUUID().slice(0, 8)}`

  beforeAll(async () => {
    pool = (await bootSyncApiFixture({ siteId: fixtureSite, deviceId: randomUUID() })).pool
  })

  afterAll(async () => {
    await pool.end()
  })

  it('provisions a verified facility with its zone, whose administrator signs in, once', async () => {
    const spec = readDemoFacilitySpec({
      ...DEMO_ENV,
      DEMO_FACILITY_ID: demoSite,
      DEMO_FACILITY_ADMIN_USERNAME: adminUsername,
    })
    await ensureDemoFacility(pool, spec)
    await ensureDemoFacility(pool, spec)

    const site = await pool.query<{
      verified: boolean
      config: {
        timeZone?: string
        city?: string
        booking?: { directoryListed?: boolean }
      }
    }>('SELECT verified_at IS NOT NULL AS verified, config FROM sites WHERE id = $1', [demoSite])
    expect(site.rows[0]?.verified).toBe(true)
    expect(site.rows[0]?.config.timeZone).toBe('Africa/Abidjan')
    expect(site.rows[0]?.config.city).toBe('Bamako')
    expect(site.rows[0]?.config.booking?.directoryListed).toBe(true)
    const admins = await pool.query('SELECT 1 FROM site_bootstrap_admins WHERE site_id = $1', [demoSite])
    expect(admins.rowCount).toBe(1)

    const login = await createApp(pool).request('/api/v1/facility/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteId: demoSite,
        username: adminUsername,
        password: 'DemoClinic2024!',
        deviceId: randomUUID(),
      }),
    })
    expect(login.status).toBe(200)
    const body = (await login.json()) as { user: { role: string }; site: { verified: boolean } }
    expect(body.user.role).toBe('ItAdmin')
    expect(body.site.verified).toBe(true)

    // The demo matches production: no staged sync_review theater on first boot.
    const reviewCount = async () =>
      withTenant(pool, demoSite, (client) =>
        client.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM sync_review WHERE site_id = $1', [
          demoSite,
        ]),
      ).then((r) => r.rows[0]?.n ?? 0)
    expect(await reviewCount()).toBe(0)
    await ensureDemoFacility(pool, spec)
    expect(await reviewCount()).toBe(0)
  })

  it('seeds the example offers once and puts the demo facility on one, keeping what the console changed', async () => {
    const siteId = `test-site-demoplans-${randomUUID().slice(0, 8)}`
    const spec = readDemoFacilitySpec({
      ...DEMO_ENV,
      DEMO_FACILITY_ID: siteId,
      DEMO_FACILITY_ADMIN_USERNAME: `demo-plans-${randomUUID().slice(0, 8)}`,
    })
    await ensureDemoFacility(pool, spec)

    const plans = await pool.query<{
      id: string
      monthly_price: number
      max_practitioners: number | null
    }>(
      `SELECT id, monthly_price, max_practitioners FROM plans
        WHERE id IN ('cabinet', 'centre-de-sante', 'clinique') ORDER BY sort_order`,
    )
    expect(plans.rows).toEqual([
      { id: 'cabinet', monthly_price: 25_000, max_practitioners: 2 },
      { id: 'centre-de-sante', monthly_price: 60_000, max_practitioners: 10 },
      { id: 'clinique', monthly_price: 150_000, max_practitioners: null },
    ])
    const contract = await pool.query<{ plan_id: string | null; paid: boolean }>(
      'SELECT plan_id, paid_until > now() AS paid FROM sites WHERE id = $1',
      [siteId],
    )
    expect(contract.rows).toEqual([{ plan_id: 'centre-de-sante', paid: true }])

    // The demo console changes a price and moves the facility to another offer, with no end date:
    // a restart keeps both.
    await pool.query(`UPDATE plans SET monthly_price = 1 WHERE id = 'cabinet'`)
    await pool.query(`UPDATE sites SET plan_id = 'clinique', paid_until = NULL WHERE id = $1`, [siteId])
    await ensureDemoFacility(pool, spec)
    const after = await pool.query<{ price: number; plan_id: string }>(
      `SELECT (SELECT monthly_price FROM plans WHERE id = 'cabinet') AS price, plan_id
         FROM sites WHERE id = $1`,
      [siteId],
    )
    expect(after.rows).toEqual([{ price: 1, plan_id: 'clinique' }])
  })

  it('heals missing sellable-module flags on an older demo site', async () => {
    const siteId = `test-site-demodules-${randomUUID().slice(0, 8)}`
    const username = `demo-mods-${randomUUID().slice(0, 8)}`
    const spec = readDemoFacilitySpec({
      ...DEMO_ENV,
      DEMO_FACILITY_ID: siteId,
      DEMO_FACILITY_ADMIN_USERNAME: username,
    })
    await ensureDemoFacility(pool, spec)

    // Sabotage: strip the entitlements an older stack would have provisioned without.
    await pool.query(`UPDATE sites SET config = config - 'moduleFlags' WHERE id = $1`, [siteId])
    const stripped = await pool.query<{ config: { moduleFlags?: Record<string, boolean> } }>(
      'SELECT config FROM sites WHERE id = $1',
      [siteId],
    )
    expect(stripped.rows[0]?.config.moduleFlags).toBeUndefined()

    await ensureDemoFacility(pool, spec)

    const healed = await pool.query<{
      config: { moduleFlags?: Record<string, boolean> }
    }>('SELECT config FROM sites WHERE id = $1', [siteId])
    expect(healed.rows[0]?.config.moduleFlags).toEqual({
      pharmacy: true,
      imaging: true,
      analytics: true,
      research: true,
    })
  })

  it('heals a stale Demo city back to the .env.demo geography without dropping the listing', async () => {
    const siteId = `test-site-demoheal-${randomUUID().slice(0, 8)}`
    const username = `demo-heal-${randomUUID().slice(0, 8)}`
    const spec = readDemoFacilitySpec({
      ...DEMO_ENV,
      DEMO_FACILITY_ID: siteId,
      DEMO_FACILITY_ADMIN_USERNAME: username,
    })
    await ensureDemoFacility(pool, spec)

    // Sabotage: a workstation seed stamps a wrong city/address/phone after the listing is already on.
    await pool.query(
      `UPDATE sites SET config = config || '{"city":"Demo","address":"1 Avenue de la Clinique","phone":"+00 20 21 00 01"}'::jsonb WHERE id = $1`,
      [siteId],
    )

    await ensureDemoFacility(pool, spec)

    const site = await pool.query<{
      config: {
        city?: string
        address?: string
        phone?: string
        latitude?: number
        booking?: { directoryListed?: boolean }
      }
    }>('SELECT config FROM sites WHERE id = $1', [siteId])
    expect(site.rows[0]?.config.city).toBe('Bamako')
    expect(site.rows[0]?.config.address).toBe('1 Avenue de la Clinique, Hamdallaye')
    expect(site.rows[0]?.config.phone).toBe('+223 00 21 00 01')
    expect(site.rows[0]?.config.latitude).toBe(12.6402)
    expect(site.rows[0]?.config.booking?.directoryListed).toBe(true)
  })
})
