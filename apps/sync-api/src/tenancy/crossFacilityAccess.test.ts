/**
 * Pins facility routes on tables without RLS (`devices` relies on hand-written `site_id` filters): a
 * second facility beside the first, every route tried across the boundary.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { PERSON_SESSION_HEADER } from '../auth/personSession.js'
import { enrollRateLimiter } from '../runtime/rateLimit.js'
import { bindDeviceToRole, openTestPool, seedSignedInSite } from '../sync/testHelpers.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

beforeEach(() => {
  enrollRateLimiter.reset()
})

async function facilityWithAdministrator() {
  const { siteId, deviceId, token } = await seedSignedInSite(pool)
  const admin = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), 'ItAdmin')
  return {
    siteId,
    deviceId,
    deviceToken: token,
    asAdmin: { Authorization: `Bearer ${admin.token}`, [PERSON_SESSION_HEADER]: admin.personSession },
  }
}

describe('facility workstations, with another facility beside', () => {
  it("lists the facility's own workstations and none of the other facility's", async () => {
    const mine = await facilityWithAdministrator()
    const theirs = await facilityWithAdministrator()

    const res = await createApp(pool).request('/api/v1/facility/devices', { headers: mine.asAdmin })
    const listed = ((await res.json()) as { devices: { deviceId: string }[] }).devices.map(
      (d) => d.deviceId,
    )

    expect(res.status).toBe(200)
    expect(listed).toContain(mine.deviceId)
    expect(listed).not.toContain(theirs.deviceId)
  })

  it("refuses to revoke the other facility's workstation, which keeps syncing", async () => {
    const mine = await facilityWithAdministrator()
    const theirs = await facilityWithAdministrator()

    const revoke = await createApp(pool).request(`/api/v1/facility/devices/${theirs.deviceId}`, {
      method: 'DELETE',
      headers: mine.asAdmin,
    })
    const stillServed = await createApp(pool).request('/api/v1/sync/status', {
      headers: { Authorization: `Bearer ${theirs.deviceToken}` },
    })

    expect(revoke.status).toBe(404)
    expect(stillServed.status).toBe(200)
  })
})
