/**
 * Entitlement review download through HTTP against a real PostgreSQL.
 *
 * The claim: an administrator can take away the facility's roster with its attestation state, as
 * JSON or CSV; the file holds every account of THIS facility (deactivated ones included), no secret,
 * nothing of another facility, a spreadsheet cannot be made to run a formula by a user's name, the
 * download is journaled, and a role without the administrative right is refused.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { createApp } from '../app.js'
import type { EntitlementExport } from './entitlementReview.js'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders } from '../sync/testHelpers.js'

describe('entitlement review export', () => {
  let pool: pg.Pool
  const siteId = `test-site-entx-${randomUUID().slice(0, 8)}`
  const otherSite = `test-site-entx-other-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  const adminUser = randomUUID()
  const deskUser = randomUUID()
  const formulaUser = randomUUID()
  const leaverUser = randomUUID()
  let admin = { token: '', personSession: '' }
  let desk = { token: '', personSession: '' }

  const app = () => createApp(pool)
  const get = (path: string, who = admin) =>
    app().request(`/api/v1/facility${path}`, {
      headers: syncAuthHeaders(who.token, who.personSession),
    })

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    admin = await bindDeviceToRole(pool, siteId, randomUUID(), adminUser, 'ItAdmin')
    desk = await bindDeviceToRole(pool, siteId, randomUUID(), deskUser, 'MedicalSecretary')
    await pool.query(
      `INSERT INTO sites (id, name, code_prefix, status) VALUES ($1, 'Autre', 'AUT', 'active')`,
      [otherSite],
    )
    const hash = JSON.stringify({ salt: 's', hash: 'h', iterations: 1 })
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'formula-user', '=HYPERLINK("http://x","click")', 'Nurse', $3),
              ($1, $4, 'leaver', 'Leaver, Dr "Q"', 'Physician', $3),
              ($5, $6, 'someone-else', 'Other Facility Person', 'Physician', $3)`,
      [siteId, formulaUser, hash, leaverUser, otherSite, randomUUID()],
    )
    await pool.query(
      `UPDATE facility_users SET deactivated_at = now() WHERE site_id = $1 AND user_id = $2`,
      [siteId, leaverUser],
    )
    // A temporary account: the formula user's last day is set.
    await pool.query(
      `UPDATE facility_users SET access_ends_on = '2026-12-31' WHERE site_id = $1 AND user_id = $2`,
      [siteId, formulaUser],
    )
    // An attested review taken BEFORE the formula user existed in its roster.
    await pool.query(
      `INSERT INTO entitlement_reviews (site_id, review_id, reviewed_by, subject_user_ids, note)
       VALUES ($1, $2, $3, $4::uuid[], 'annual')`,
      [siteId, randomUUID(), adminUser, [adminUser, deskUser]],
    )
  })

  afterAll(async () => {
    if (pool) await pool.query('DELETE FROM entitlement_reviews WHERE site_id = $1', [siteId])
    await pool?.end()
  })

  it('downloads the roster as JSON: every account of this facility, attestation state, no secret', async () => {
    const res = await get('/entitlement-review/export')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as EntitlementExport
    expect(body.siteId).toBe(siteId)
    expect(body.latestReview?.note).toBe('annual')
    expect(body.overdue).toBe(false)
    const byId = new Map(body.users.map((u) => [u.userId, u]))
    expect(byId.get(adminUser)).toMatchObject({
      role: 'ItAdmin',
      status: 'active',
      inLatestReview: true,
      latestDecision: 'kept',
    })
    expect(byId.get(formulaUser)).toMatchObject({
      status: 'active',
      inLatestReview: false,
      accessEndsOn: '2026-12-31',
    })
    expect(byId.get(adminUser)?.accessEndsOn).toBeNull()
    expect(byId.get(leaverUser)).toMatchObject({ status: 'deactivated', role: 'Physician' })
    expect(byId.get(leaverUser)?.deactivatedAt).not.toBeNull()
    // Another facility's account is not there, and no credential field is.
    expect(body.users.some((u) => u.username === 'someone-else')).toBe(false)
    const raw = JSON.stringify(body)
    expect(raw).not.toMatch(/password|hash|totp_secret|salt/i)
  })

  it('downloads the same roster as CSV, defanging a name that would start a spreadsheet formula', async () => {
    const res = await get('/entitlement-review/export?format=csv')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/csv')
    expect(res.headers.get('content-disposition')).toContain('entitlement-review.csv')
    const csv = await res.text()
    const lines = csv.trimEnd().split('\n')
    expect(lines[0]).toBe(
      'userId,username,name,role,status,deactivatedAt,accessEndsOn,lastSuccessfulLoginAt,idle,mfaMode,totpEnrolled,inLatestReview,latestDecision,latestReviewAt',
    )
    // The formula is neutralised with a leading quote and the cell is quoted for its commas/quotes.
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""click"")"`)
    expect(csv).not.toMatch(/,=HYPERLINK/)
    // A name with a comma and quotes stays one cell.
    expect(csv).toContain('"Leaver, Dr ""Q"""')
    expect(csv).not.toContain('Other Facility Person')
    expect(lines.find((l) => l.includes('formula-user'))).toContain(',2026-12-31,')
  })

  it('journals each download, in the facility journal, with the administrator who took it', async () => {
    const before = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM access_audit WHERE site_id = $1 AND action = 'entitlement-review.export'`,
      [siteId],
    )
    expect((await get('/entitlement-review/export')).status).toBe(200)
    const after = await pool.query<{ n: string; user_id: string }>(
      `SELECT count(*)::text AS n, max(user_id::text) AS user_id FROM access_audit
        WHERE site_id = $1 AND action = 'entitlement-review.export'`,
      [siteId],
    )
    expect(Number(after.rows[0]?.n)).toBe(Number(before.rows[0]?.n) + 1)
    expect(after.rows[0]?.user_id).toBe(adminUser)
  })

  it('refuses a role without the administrative right, an unknown format and no session', async () => {
    expect((await get('/entitlement-review/export', desk)).status).toBe(403)
    expect((await get('/entitlement-review/export?format=xml')).status).toBe(400)
    const anonymous = await app().request('/api/v1/facility/entitlement-review/export')
    expect(anonymous.status).toBe(401)
  })
})
