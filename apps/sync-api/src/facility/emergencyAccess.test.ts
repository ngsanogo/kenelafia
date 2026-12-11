/**
 * The review of emergency accesses through HTTP against a real PostgreSQL (ADR 0009).
 *
 * The claim: an emergency row of the journal waits until someone other than its author decides,
 * once; the list never carries the reason; the reason and each decision leave their own journal
 * row; a row that is not an emergency, or belongs to another facility, cannot be reviewed.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import type {
  EmergencyAccessReasonResponse,
  EmergencyAccessResponse,
  EmergencyAccessReview,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders } from '../sync/testHelpers.js'

type Who = { token: string; personSession: string }

describe('emergency access review', () => {
  let pool: pg.Pool
  const siteId = `test-site-emerg-${randomUUID().slice(0, 8)}`
  const otherSiteId = `test-site-emerg-${randomUUID().slice(0, 8)}`
  const adminUser = randomUUID()
  const secondAdminUser = randomUUID()
  const nurseUser = randomUUID()
  const deskUser = randomUUID()
  const otherNurseUser = randomUUID()
  let admin: Who
  let secondAdmin: Who
  let nurse: Who
  let desk: Who
  let otherNurse: Who
  let otherAdmin: Who
  const reason = 'patient inconscient, médecin injoignable'

  const app = () => createApp(pool)
  const pushAudit = (who: Who, events: unknown[]) =>
    app().request('/api/v1/sync/audit', {
      method: 'POST',
      headers: syncAuthHeaders(who.token, who.personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ events }),
    })
  const event = (userId: string, over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    at: new Date().toISOString(),
    userId,
    action: 'break-glass',
    emergency: true,
    reason,
    targetType: 'Patient',
    targetId: randomUUID(),
    ...over,
  })
  const list = (who: Who, status?: string) =>
    app().request(`/api/v1/facility/emergency-access${status ? `?status=${status}` : ''}`, {
      headers: syncAuthHeaders(who.token, who.personSession),
    })
  const readReason = (who: Who, id: string) =>
    app().request(`/api/v1/facility/emergency-access/${id}/reason`, {
      headers: syncAuthHeaders(who.token, who.personSession),
    })
  const review = (who: Who, id: string, decision: unknown) =>
    app().request(`/api/v1/facility/emergency-access/${id}/review`, {
      method: 'POST',
      headers: syncAuthHeaders(who.token, who.personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ decision }),
    })
  const journalRows = async (action: string, targetId: string) => {
    const { rows } = await pool.query<{ user_id: string }>(
      'SELECT user_id FROM access_audit WHERE site_id = $1 AND action = $2 AND target_id = $3',
      [siteId, action, targetId],
    )
    return rows
  }
  const code = async (res: Response) => ((await res.json()) as { code: string }).code

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId: randomUUID() })
    pool = boot.pool
    admin = await bindDeviceToRole(pool, siteId, randomUUID(), adminUser, 'ItAdmin')
    secondAdmin = await bindDeviceToRole(pool, siteId, randomUUID(), secondAdminUser, 'ItAdmin')
    nurse = await bindDeviceToRole(pool, siteId, randomUUID(), nurseUser, 'Nurse')
    desk = await bindDeviceToRole(pool, siteId, randomUUID(), deskUser, 'Cashier')
    otherNurse = await bindDeviceToRole(pool, otherSiteId, randomUUID(), otherNurseUser, 'Nurse')
    otherAdmin = await bindDeviceToRole(pool, otherSiteId, randomUUID(), randomUUID(), 'ItAdmin')
  })

  afterAll(async () => {
    if (pool) {
      await pool.query('DELETE FROM emergency_access_reviews WHERE site_id = ANY($1)', [
        [siteId, otherSiteId],
      ])
    }
    await pool?.end()
  })

  it('lists a pushed break-glass as pending, without its reason, and journals the read', async () => {
    const ev = event(nurseUser)
    expect((await pushAudit(nurse, [ev])).status).toBe(200)

    const res = await list(admin)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('inconscient')
    const body = JSON.parse(text) as EmergencyAccessResponse
    const row = body.entries.find((e) => e.id === ev.id)
    expect(row).toMatchObject({ action: 'break-glass', emergency: true, review: null })
    expect(row?.authoritativeUserId).toBe(nurseUser)
    expect(body.pendingCount).toBeGreaterThanOrEqual(1)

    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM access_audit
        WHERE site_id = $1 AND action = 'journal.view' AND user_id = $2`,
      [siteId, adminUser],
    )
    expect(rows[0].n).toBeGreaterThanOrEqual(1)
  })

  it('gives the reason to the reviewer, and journals that it was read', async () => {
    const ev = event(nurseUser)
    await pushAudit(nurse, [ev])
    const res = await readReason(admin, ev.id)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(((await res.json()) as EmergencyAccessReasonResponse).reason).toBe(reason)
    expect(await journalRows('emergency-access.reason.read', ev.id)).toEqual([{ user_id: adminUser }])
  })

  it('records one decision, refuses a second, and moves the row to the reviewed list', async () => {
    const ev = event(nurseUser)
    await pushAudit(nurse, [ev])

    const first = await review(admin, ev.id, 'justified')
    expect(first.status).toBe(201)
    const { review: decided } = (await first.json()) as { review: EmergencyAccessReview }
    expect(decided).toMatchObject({ decision: 'justified', reviewedBy: adminUser })

    const again = await review(secondAdmin, ev.id, 'escalated')
    expect(again.status).toBe(409)
    expect(await code(again)).toBe('emergency.already_reviewed')

    const pending = (await (await list(admin, 'pending')).json()) as EmergencyAccessResponse
    expect(pending.entries.some((e) => e.id === ev.id)).toBe(false)
    const reviewed = (await (await list(admin, 'reviewed')).json()) as EmergencyAccessResponse
    expect(reviewed.entries.find((e) => e.id === ev.id)?.review).toMatchObject({
      decision: 'justified',
      reviewedBy: adminUser,
    })
    expect(await journalRows('emergency-access.review', ev.id)).toEqual([{ user_id: adminUser }])
  })

  it('refuses the author: declared, or proven by the server', async () => {
    // A safety override the administrator wrote on their own workstation.
    const own = event(adminUser, { action: 'safety-override' })
    await pushAudit(admin, [own])
    const ownReview = await review(admin, own.id, 'justified')
    expect(ownReview.status).toBe(403)
    expect(await code(ownReview)).toBe('emergency.self_review')

    // Sent from the administrator's session under a colleague's name: the server proved who sent it.
    const forged = event(nurseUser)
    await pushAudit(admin, [forged])
    const forgedReview = await review(admin, forged.id, 'justified')
    expect(forgedReview.status).toBe(403)

    // Someone else may decide on both.
    expect((await review(secondAdmin, own.id, 'escalated')).status).toBe(201)
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM emergency_access_reviews WHERE site_id = $1 AND audit_id = $2',
      [siteId, forged.id],
    )
    expect(rows[0].n).toBe(0)
  })

  it('answers not found for a row that is not an emergency, an unknown id, or another facility', async () => {
    const plain = event(nurseUser, { action: 'view-record', emergency: false, reason: undefined })
    await pushAudit(nurse, [plain])
    const elsewhere = event(otherNurseUser)
    expect((await pushAudit(otherNurse, [elsewhere])).status).toBe(200)

    for (const id of [plain.id, randomUUID(), elsewhere.id]) {
      const decided = await review(admin, id, 'justified')
      expect(decided.status).toBe(404)
      expect(await code(decided)).toBe('emergency.not_found')
      expect((await readReason(admin, id)).status).toBe(404)
    }
    const theirs = (await (await list(admin)).json()) as EmergencyAccessResponse
    expect(theirs.entries.some((e) => e.id === elsewhere.id)).toBe(false)
    // The other facility's administrator sees their own.
    const own = (await (await list(otherAdmin)).json()) as EmergencyAccessResponse
    expect(own.entries.map((e) => e.id)).toContain(elsewhere.id)
  })

  it('refuses a malformed request, and a role without the journal', async () => {
    const ev = event(nurseUser)
    await pushAudit(nurse, [ev])
    expect((await review(admin, ev.id, 'maybe')).status).toBe(400)
    expect((await review(admin, 'not-a-uuid', 'justified')).status).toBe(400)
    expect((await list(admin, 'all')).status).toBe(400)
    expect((await list(desk)).status).toBe(403)
    expect((await review(desk, ev.id, 'justified')).status).toBe(403)
    expect((await readReason(nurse, ev.id)).status).toBe(403)
  })
})
