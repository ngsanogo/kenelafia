import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { assertReady } from '../test/support.js'
import {
  bindDeviceToRole,
  bootSyncApiFixture,
  TEST_ENROLL_SECRET,
  syncAuthHeaders,
} from './testHelpers.js'

/**
 * The crash receiver, exercised over real HTTP.
 *
 * WHY THIS FILE EXISTS. `upsertTelemetryCounters` had unit coverage and the wire vocabulary had
 * contract coverage, but nothing went through the ROUTE — a known false-green pattern
 * ("unit tests never touch the real HTTP layer"). Everything this suite proves is invisible to a
 * direct function call: the mount path, the device bearer, the role-less exception, and the fact
 * that a refused payload leaves no row behind.
 *
 * This is also the acceptance proof that a synthetic failure reaches the receiver that ships with
 * the product, and PHI cannot ride along.
 */
describe('sync telemetry receiver (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''

  /** Today by the SERVER's clock: `isPlausibleTelemetryDay` rejects a day too far from it. */
  const today = new Date().toISOString().slice(0, 10)

  /** A counter as a workstation actually sends it. `epoch` is per-call so tests cannot merge. */
  function counter(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      epoch: randomUUID(),
      day: today,
      code: 'error.boundary',
      module: 'prescription',
      role: 'Physician',
      errorName: 'TypeError',
      duration: '-',
      navigation: '-',
      appVersion: '0.1.0',
      engine: 'chromium-142',
      count: 3,
      ...over,
    }
  }

  async function storedRowsFor(device: string): Promise<number> {
    // Superuser read (RLS does not apply): we are asserting what is DURABLY there, not what the
    // tenant-scoped route chooses to show.
    const res = await pool.query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM client_telemetry WHERE site_id = $1 AND device_id = $2',
      [siteId, device],
    )
    return Number(res.rows[0]?.n ?? '0')
  }

  /** Enrol a workstation and DO NOT bind a user to it — `auth.role` stays null. */
  async function enrolRoleLessDevice(): Promise<{ id: string; token: string }> {
    const id = randomUUID()
    const res = await createApp(pool).request('/api/v1/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
      body: JSON.stringify({ siteId, siteName: 'CSCOM Test', codePrefix: 'CSK', deviceId: id }),
    })
    expect(res.status).toBe(200)
    return { id, token: ((await res.json()) as { token: string }).token }
  }

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    personSession = boot.personSession
  })

  afterAll(async () => {
    await pool?.end()
  })

  it('stores what a workstation reports and serves it back on the admin route', async () => {
    assertReady(token, 'token')
    const app = createApp(pool)
    const before = await storedRowsFor(deviceId)

    const push = await app.request('/api/v1/sync/telemetry', {
      method: 'POST',
      headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ counters: [counter({ code: 'error.boundary', count: 7 })] }),
    })
    expect(push.status).toBe(200)
    const pushed = (await push.json()) as { accepted: number; skipped: number }
    expect(pushed).toMatchObject({ accepted: 1, skipped: 0 })
    expect(await storedRowsFor(deviceId)).toBe(before + 1)

    // The product owner's actual read path: the same data, through the admin endpoint the Stability
    // panel calls. Reading needs `admin:sync`, which the main fixture device (a Physician) does
    // NOT hold — reporting a crash and studying the establishment's crashes are different acts.
    // Asserting the COUNT the row carries, not merely that some row exists: a presence check over
    // a table several devices write to is satisfied by another writer.
    const { token: adminToken } = await bindDeviceToRole(
      pool,
      siteId,
      randomUUID(),
      '00000000-0000-4000-8000-0000000002a1',
      'ItAdmin',
    )
    const read = await app.request('/api/v1/sync/telemetry', {
      method: 'GET',
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    expect(read.status).toBe(200)
    const body = (await read.json()) as {
      counters: { day: string; code: string; errorName: string; count: number }[]
    }
    const mine = body.counters.filter(
      (r) => r.day === today && r.code === 'error.boundary' && r.errorName === 'TypeError',
    )
    expect(mine.length).toBeGreaterThan(0)
    expect(mine.reduce((sum, r) => sum + Number(r.count), 0)).toBeGreaterThanOrEqual(7)
  })

  /**
   * The exception `routes.ts` documents at length.
   *
   * A workstation that crashes at login, or one enrolled before a user is assigned, has
   * `auth.role === null` — the fail-CLOSED state everywhere else in that file. Writing telemetry
   * is deliberately allowed there, because gating it on a role would silence exactly the broken
   * machines whose failures we need. This test is what stops a future "consistency" fix from
   * quietly removing the reason the exception exists.
   */
  it('accepts a report from a role-less device — the broken machine must still be heard', async () => {
    const bare = await enrolRoleLessDevice()
    expect(await storedRowsFor(bare.id)).toBe(0)

    const res = await createApp(pool).request('/api/v1/sync/telemetry', {
      method: 'POST',
      headers: { Authorization: `Bearer ${bare.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ counters: [counter({ code: 'app.unclean_restart', role: '-' })] }),
    })
    expect(res.status).toBe(200)
    expect((await res.json()) as { accepted: number }).toMatchObject({ accepted: 1 })
    expect(await storedRowsFor(bare.id)).toBe(1)
  })

  /**
   * The other half of that asymmetry, and what makes it safe to keep: anyone may REPORT a failure,
   * only an administrator may STUDY the establishment's. Without this, "role-less devices may
   * write" would have no boundary on the read side.
   */
  it('refuses the administrator read to a role-less device AND to a mere clinical role', async () => {
    assertReady(token, 'token')
    const app = createApp(pool)

    const bare = await enrolRoleLessDevice()
    const asBare = await app.request('/api/v1/sync/telemetry', {
      method: 'GET',
      headers: { Authorization: `Bearer ${bare.token}` },
    })
    expect(asBare.status).not.toBe(200)
    expect((await asBare.json()) as { code: string }).toMatchObject({ code: 'auth.role_required' })

    // Separation of duties: the main fixture device is a Physician — clinical, and deliberately
    // without `admin:sync`. Facility-wide crash counters are pseudonymous (deviceId + role + day
    // identifies a person in a solo practice), so a clinical role must not be able to read them.
    const asPhysician = await app.request('/api/v1/sync/telemetry', {
      method: 'GET',
      headers: syncAuthHeaders(token, personSession),
    })
    expect(asPhysician.status).not.toBe(200)
    expect((await asPhysician.json()) as { code: string }).toMatchObject({
      code: 'auth.role_required',
    })
  })

  /**
   * PHI cannot reach storage even from a workstation that tries.
   *
   * `errorName` is the field a sanitizer waves through: `TraoreAwaNotFoundError` is short and
   * alphanumeric and looks like every legitimate error name in the repo. Only the closed allowlist
   * stops it — and only a test at THIS layer proves the allowlist is on the route, not merely
   * exported from the contract package.
   *
   * The oracle is the row count, not the status code: a 400 that had already written would be the
   * failure this exists to exclude.
   */
  it('refuses an out-of-vocabulary payload at the wire and stores nothing', async () => {
    assertReady(token, 'token')
    const app = createApp(pool)
    const before = await storedRowsFor(deviceId)

    for (const phi of [
      { errorName: 'TraoreAwaNotFoundError' },
      { code: 'patient.viewed' },
      { module: 'dossier-de-madame-traore' },
      { appVersion: 'Traoré Awa' },
      { engine: 'Mozilla/5.0 (Linux; Android 9; TECNO-KC2)' },
      { code: 'prescription.safety_overridden', rule: 'allergie-amoxicilline-traore' },
    ]) {
      const res = await app.request('/api/v1/sync/telemetry', {
        method: 'POST',
        headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ counters: [counter(phi)] }),
      })
      expect(res.status, `${JSON.stringify(phi)} should be refused`).toBe(400)
    }

    expect(await storedRowsFor(deviceId)).toBe(before)
  })

  /**
   * The override rate of one rule, over every workstation of the facility.
   *
   * Two workstations report the same rules; one of them sends its running total twice (a retried
   * push), which must not count twice. A workstation older than the rule dimension sends no `rule`:
   * its counter is kept under '-', in a row of its own, and says nothing about a rule.
   */
  it('sums the prescription alerts per rule across workstations, without a rule-less one', async () => {
    const app = createApp(pool)
    const physician = 'Physician'
    const first = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), physician)
    const second = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), physician)
    const alert = (code: string, rule: string | undefined, count: number, epoch: string) => {
      const c = counter({ code, module: '-', role: physician, errorName: '-', count, epoch })
      if (rule === undefined) delete c.rule
      else c.rule = rule
      return c
    }
    const push = async (
      device: { token: string; personSession: string },
      counters: Record<string, unknown>[],
    ) => {
      const res = await app.request('/api/v1/sync/telemetry', {
        method: 'POST',
        headers: syncAuthHeaders(device.token, device.personSession, {
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({ counters }),
      })
      expect(res.status).toBe(200)
      expect((await res.json()) as { accepted: number }).toMatchObject({ accepted: counters.length })
    }

    const firstEpoch = randomUUID()
    const firstBatch = [
      alert('prescription.safety_blocked', 'allergy-direct', 4, firstEpoch),
      alert('prescription.safety_overridden', 'allergy-direct', 3, firstEpoch),
      alert('prescription.safety_blocked', 'interaction', 2, firstEpoch),
      alert('prescription.safety_warning', 'dose-unverifiable', 5, firstEpoch),
    ]
    await push(first, firstBatch)
    await push(first, firstBatch)
    const secondEpoch = randomUUID()
    await push(second, [
      alert('prescription.safety_blocked', 'allergy-direct', 1, secondEpoch),
      alert('prescription.safety_overridden', 'allergy-direct', 1, secondEpoch),
      // An older workstation: same code, no rule at all.
      alert('prescription.safety_overridden', undefined, 9, secondEpoch),
    ])

    const stored = await pool.query<{ rule: string; count: number }>(
      `SELECT rule, count FROM client_telemetry
        WHERE site_id = $1 AND epoch = $2 AND code = 'prescription.safety_overridden'
        ORDER BY rule`,
      [siteId, secondEpoch],
    )
    expect(stored.rows).toEqual([
      { rule: '-', count: 9 },
      { rule: 'allergy-direct', count: 1 },
    ])

    const { token: adminToken } = await bindDeviceToRole(
      pool,
      siteId,
      randomUUID(),
      '00000000-0000-4000-8000-0000000002a2',
      'ItAdmin',
    )
    const read = await app.request('/api/v1/sync/telemetry', {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    expect(read.status).toBe(200)
    const body = (await read.json()) as { safetyRules: unknown[] }
    expect(body.safetyRules).toEqual([
      { rule: 'allergy-direct', blocked: 5, overridden: 4, warned: 0 },
      { rule: 'dose-unverifiable', blocked: 0, overridden: 0, warned: 5 },
      { rule: 'interaction', blocked: 2, overridden: 0, warned: 0 },
    ])
  })

  /**
   * An unauthenticated caller has no way in. The receiver ships enabled, so its exposure is worth
   * pinning: it is reachable only behind the device bearer, never as an open ingest.
   */
  it('refuses a report with no device token', async () => {
    const res = await createApp(pool).request('/api/v1/sync/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ counters: [counter()] }),
    })
    expect(res.status).toBe(401)
  })
})
