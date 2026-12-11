import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { bootSyncApiFixture } from '../sync/testHelpers.js'
import { ensureDemoFacility, readDemoFacilitySpec } from './demoFacility.js'
import { DEMO_PERSON_ACCOUNT, ensureDemoPersonAccount } from './demoPersonAccount.js'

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

describe('ensureDemoPersonAccount', () => {
  let pool: pg.Pool
  const fixtureSite = `test-site-demoperson-${randomUUID().slice(0, 8)}`

  beforeAll(async () => {
    pool = (await bootSyncApiFixture({ siteId: fixtureSite, deviceId: randomUUID() })).pool
  })

  afterAll(async () => {
    await pool.end()
  })

  it('creates the patient person once, and ensureDemoFacility keeps it', async () => {
    await ensureDemoPersonAccount(pool)
    await ensureDemoPersonAccount(pool)

    const rows = await pool.query<{ login: string; display_name: string }>(
      'SELECT login, display_name FROM persons WHERE login = $1',
      [DEMO_PERSON_ACCOUNT.login],
    )
    expect(rows.rowCount).toBe(1)
    expect(rows.rows[0]?.display_name).toBe(DEMO_PERSON_ACCOUNT.displayName)

    const siteId = `test-site-demopersonfac-${randomUUID().slice(0, 8)}`
    const username = `demo-person-${randomUUID().slice(0, 8)}`
    const spec = readDemoFacilitySpec({
      ...DEMO_ENV,
      DEMO_FACILITY_ID: siteId,
      DEMO_FACILITY_ADMIN_USERNAME: username,
    })
    await ensureDemoFacility(pool, spec)
    const again = await pool.query('SELECT COUNT(*)::int AS n FROM persons WHERE login = $1', [
      DEMO_PERSON_ACCOUNT.login,
    ])
    expect(again.rows[0]?.n).toBe(1)
  })
})
