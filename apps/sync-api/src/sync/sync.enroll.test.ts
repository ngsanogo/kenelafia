import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { DEFAULT_SITE_SECURITY } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { bootSyncApiFixture, TEST_ENROLL_SECRET } from './testHelpers.js'

describe('sync API (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  const extraSites: string[] = []

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
  })

  afterAll(async () => {
    await pool?.end()
  })

  /**
   * `/enroll` upserts `devices` by the GLOBAL primary key `id`. A caller holding a valid enrolment
   * token for THEIR OWN site who knew a device UUID belonging to ANOTHER site could re-mint that
   * device's token and inherit its tenant + role. The device id is not a secret (it is the HLC node
   * id), so the upsert refuses a cross-site collision and, on any shared-secret re-enrol, resets
   * `user_id` to null (fail-closed to role=null).
   */
  describe('POST /enroll — cross-site device takeover guard (C-1)', () => {
    const enroll = (over: Record<string, unknown>) =>
      createApp(pool).request('/api/v1/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
        body: JSON.stringify({ siteName: 'CSCOM Test', codePrefix: 'CSK', ...over }),
      })

    it('REFUSES a device id already registered to another site (409), leaving the victim intact', async () => {
      const foreignSite = `test-site-foreign-${Date.now()}`
      extraSites.push(foreignSite)
      const foreignDevice = randomUUID() // unique per run — see the deviceId note (no 409 on residue)
      const first = await enroll({
        siteId: foreignSite,
        siteName: 'CSCOM Foreign',
        codePrefix: 'CSF',
        deviceId: foreignDevice,
      })
      expect(first.status).toBe(200)

      const before = await pool.query<{ site_id: string; token_hash: string }>(
        'SELECT site_id, token_hash FROM devices WHERE id = $1',
        [deviceId],
      )
      // The attack: enrol OUR main `deviceId` (owned by `siteId`) under the foreign site.
      const res = await enroll({
        siteId: foreignSite,
        siteName: 'CSCOM Foreign',
        codePrefix: 'CSF',
        deviceId,
      })
      expect(res.status).toBe(409)
      expect(((await res.json()) as { code: string }).code).toBe('enroll.device_conflict')

      const after = await pool.query<{ site_id: string; token_hash: string }>(
        'SELECT site_id, token_hash FROM devices WHERE id = $1',
        [deviceId],
      )
      expect(after.rows[0].site_id).toBe(siteId)
      expect(after.rows[0].token_hash).toBe(before.rows[0].token_hash)
    })

    it('a shared-secret re-enrol resets user_id to null (fail-closed to role=null)', async () => {
      const dev = randomUUID() // unique per run — see the deviceId note (no 409 on residue)
      const site = `test-site-selfenrol-${Date.now()}`
      extraSites.push(site)
      expect(
        (await enroll({ siteId: site, siteName: 'CSCOM Self', codePrefix: 'CSS', deviceId: dev }))
          .status,
      ).toBe(200)
      const u = '00000000-0000-4000-8000-00000000c1a0'
      await pool.query(
        `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
         VALUES ($1, $2, 'selfenrol-u', 'U', 'Physician', $3) ON CONFLICT (site_id, user_id) DO NOTHING`,
        [site, u, JSON.stringify({ salt: 's', hash: 'h', iterations: 1 })],
      )
      await pool.query('UPDATE devices SET user_id = $1 WHERE id = $2', [u, dev])

      // Re-enrol via the shared secret: the device must drop back to role=null.
      expect(
        (await enroll({ siteId: site, siteName: 'CSCOM Self', codePrefix: 'CSS', deviceId: dev }))
          .status,
      ).toBe(200)
      const row = await pool.query<{ user_id: string | null }>(
        'SELECT user_id FROM devices WHERE id = $1',
        [dev],
      )
      expect(row.rows[0].user_id).toBeNull()
    })
  })

  /**
   * A wrong development secret is not a lesser credential: the request is treated as an
   * installation-key enrollment without a key, and creates nothing. In production the shared
   * secret is never honoured at all (`config.test.ts`), so this is the only door it can knock on.
   */
  it('legacy shared-secret enroll writes DEFAULT_SITE_SECURITY (MFA on), and keeps an existing row', async () => {
    const fresh = `test-site-security-${Date.now()}`
    extraSites.push(fresh)
    const enroll = await createApp(pool).request('/api/v1/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
      body: JSON.stringify({
        siteId: fresh,
        siteName: 'CSCOM Security',
        codePrefix: 'CSS',
        deviceId: randomUUID(),
      }),
    })
    expect(enroll.status).toBe(200)
    const row = await pool.query<{ security_settings: unknown }>(
      'SELECT security_settings FROM sites WHERE id = $1',
      [fresh],
    )
    expect(row.rows[0].security_settings).toEqual(DEFAULT_SITE_SECURITY)

    // A provisioned site that already holds a weaker setting must not be overwritten on re-enrol.
    await pool.query(`UPDATE sites SET security_settings = $2::jsonb WHERE id = $1`, [
      fresh,
      JSON.stringify({ recoveryKeyEnabled: true, mfaNewDeviceEnabled: false, mfaMandatory: false }),
    ])
    expect(
      (
        await createApp(pool).request('/api/v1/enroll', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
          body: JSON.stringify({
            siteId: fresh,
            siteName: 'CSCOM Security',
            codePrefix: 'CSS',
            deviceId: randomUUID(),
          }),
        })
      ).status,
    ).toBe(200)
    const kept = await pool.query<{ security_settings: unknown }>(
      'SELECT security_settings FROM sites WHERE id = $1',
      [fresh],
    )
    expect(kept.rows[0].security_settings).toEqual({
      recoveryKeyEnabled: true,
      mfaNewDeviceEnabled: false,
      mfaMandatory: false,
    })
  })

  it('a wrong shared secret enrolls nothing and asks for the installation key', async () => {
    const strangerSite = `test-site-stranger-${Date.now()}`
    const res = await createApp(pool).request('/api/v1/enroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sync-Enroll-Secret': `${TEST_ENROLL_SECRET}-wrong`,
      },
      body: JSON.stringify({
        siteId: strangerSite,
        siteName: 'CSCOM Stranger',
        codePrefix: 'CSX',
        deviceId: randomUUID(),
      }),
    })
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ code: 'enroll.missing_token' })
    const created = await pool.query('SELECT 1 FROM sites WHERE id = $1', [strangerSite])
    expect(created.rowCount).toBe(0)
  })

  // Every route inherits an app-level body ceiling, including /enroll, which is UNAUTHENTICATED: the
  // limit runs before the handler, so an oversized body is refused (413) without the server ever
  // buffering it whole or reaching validation.
  it('refuses an oversized body on the unauthenticated /enroll route (413)', async () => {
    const twoMegOver = 'x'.repeat(2 * 1024 * 1024 + 1024)
    const res = await createApp(pool).request('/api/v1/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
      body: JSON.stringify({
        siteId,
        siteName: 'CSCOM',
        codePrefix: 'CSK',
        deviceId,
        bloat: twoMegOver,
      }),
    })
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ code: 'request.payload_too_large' })
  })
})
