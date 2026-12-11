/**
 * An access review through HTTP against a real PostgreSQL (ADR 0002).
 *
 * The claim: a review is recorded only when every open account of the facility has its decision,
 * kept and removed apart, with nothing recorded when one is missing; it never keeps a closed
 * account nor decides for one the facility does not hold; and a role without the administrative
 * right is refused.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import type { AccessReviewRequest } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import type { EntitlementExport, EntitlementReviewRow } from './entitlementReview.js'
import {
  TEST_AUTHOR,
  TEST_MAIN_USER,
  bindDeviceToRole,
  bootSyncApiFixture,
  syncAuthHeaders,
} from '../sync/testHelpers.js'

describe('access review', () => {
  let pool: pg.Pool
  const siteId = `test-site-review-${randomUUID().slice(0, 8)}`
  const adminUser = randomUUID()
  const deskUser = randomUUID()
  const physicianUser = randomUUID()
  const leaverUser = randomUUID()
  let admin = { token: '', personSession: '' }
  let desk = { token: '', personSession: '' }

  const post = (body: unknown, who = admin) =>
    createApp(pool).request('/api/v1/facility/entitlement-review', {
      method: 'POST',
      headers: syncAuthHeaders(who.token, who.personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    })
  const reviews = async (): Promise<number> => {
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM entitlement_reviews WHERE site_id = $1',
      [siteId],
    )
    return rows[0]?.n ?? 0
  }
  const keep = (userId: string) => ({ userId, decision: 'keep' as const })
  const remove = (userId: string) => ({ userId, decision: 'remove' as const })
  // Every account the fixture opens: the two it signs in, and the four set up here but the leaver.
  const openAccounts = () => [TEST_MAIN_USER, TEST_AUTHOR, adminUser, deskUser]

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId: randomUUID() })
    pool = boot.pool
    admin = await bindDeviceToRole(pool, siteId, randomUUID(), adminUser, 'ItAdmin')
    desk = await bindDeviceToRole(pool, siteId, randomUUID(), deskUser, 'MedicalSecretary')
    await bindDeviceToRole(pool, siteId, randomUUID(), physicianUser, 'Physician')
    await bindDeviceToRole(pool, siteId, randomUUID(), leaverUser, 'Nurse')
    await pool.query(
      'UPDATE facility_users SET deactivated_at = now() WHERE site_id = $1 AND user_id = $2',
      [siteId, leaverUser],
    )
  })

  afterAll(async () => {
    if (pool) await pool.query('DELETE FROM entitlement_reviews WHERE site_id = $1', [siteId])
    await pool?.end()
  })

  it('refuses a review that leaves an open account undecided, and records nothing', async () => {
    const before = await reviews()
    const res = await post({ decisions: [...openAccounts().map(keep)] } satisfies AccessReviewRequest)
    expect(res.status).toBe(409)
    expect(((await res.json()) as { code: string }).code).toBe('review.incomplete')
    expect(await reviews()).toBe(before)
  })

  it('refuses keeping a closed account, and deciding for one the facility does not hold', async () => {
    const all = [...openAccounts().map(keep), keep(physicianUser)]
    const keptLeaver = await post({ decisions: [...all, keep(leaverUser)] })
    const stranger = await post({ decisions: [...all, remove(randomUUID())] })
    expect(keptLeaver.status).toBe(422)
    expect(stranger.status).toBe(422)
    expect(((await stranger.json()) as { code: string }).code).toBe('review.unknown_account')
  })

  it('records a whole review, kept and removed apart, and the export says each decision', async () => {
    const res = await post({
      decisions: [...openAccounts().map(keep), remove(physicianUser)],
      note: 'revue annuelle',
    } satisfies AccessReviewRequest)
    expect(res.status).toBe(201)
    const { latest } = (await res.json()) as { latest: EntitlementReviewRow }
    expect([...latest.subjectUserIds].sort()).toEqual([...openAccounts()].sort())
    expect(latest.removedUserIds).toEqual([physicianUser])
    expect(latest.note).toBe('revue annuelle')

    const exported = await createApp(pool).request('/api/v1/facility/entitlement-review/export', {
      headers: syncAuthHeaders(admin.token, admin.personSession),
    })
    const body = (await exported.json()) as EntitlementExport
    const decision = new Map(body.users.map((u) => [u.userId, u.latestDecision]))
    expect(decision.get(adminUser)).toBe('kept')
    expect(decision.get(physicianUser)).toBe('removed')
    // Closed before the review: not under it.
    expect(decision.get(leaverUser)).toBeNull()
  })

  it('takes a removal the sync already applied: the account may be closed by the time it lands', async () => {
    const res = await post({
      decisions: [...openAccounts().map(keep), keep(physicianUser), remove(leaverUser)],
    })
    expect(res.status).toBe(201)
  })

  it('refuses a role without the administrative right', async () => {
    const res = await post({ decisions: openAccounts().map(keep) }, desk)
    expect(res.status).toBe(403)
  })
})
