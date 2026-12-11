import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { assertReady } from '../test/support.js'
import type { SyncStatusResponse, SyncSummaryResponse } from '@kenelafia/api-contract'
import { bindDeviceToRole, bootSyncApiFixture, syncAuthHeaders } from './testHelpers.js'

/**
 * `GET /api/v1/sync/summary` — the "what changed?" probe that lets a workstation pull only
 * the kinds that moved instead of one GET per kind. Two properties must hold:
 *  1. it reports the site's MAX `updated_at_hlc` per type and max purge seq (correctness);
 *  2. it is ROLE-FILTERED with the same `canReadEntityWithRevokes` gate as `/entities/:type` — a role never
 *     sees a kind it may not read (security; the whole optimisation must not leak metadata a pull
 *     would 403).
 *
 * The summary reads only `entity_type`/`updated_at_hlc` — never the payload — so rows are inserted
 * raw (cleartext), exactly as the pull suite seeds its fixtures. Site id is unique per run; the
 * suite's afterAll sweep removes every row.
 */
describe('sync summary endpoint (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-summary-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  let token = ''

  const dev = randomUUID()
  const hlc = (millis: string, counter: string) => `${millis}:${counter}:${dev}`
  // Two Patients (the later HLC must win as MAX) and one FormDefinition (non-PHI, readable by any role).
  const patientOldHlc = hlc('009000000000001', '00001')
  const patientNewHlc = hlc('009000000000002', '00001')
  const formHlc = hlc('009000000000003', '00001')

  async function seedEntity(type: string, id: string, updatedAtHlc: string): Promise<void> {
    await withTenant(pool, siteId, (client) =>
      client.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
           VALUES ($1, $2, $3, $4, 1, $5)
           ON CONFLICT (site_id, entity_type, id) DO UPDATE SET updated_at_hlc = EXCLUDED.updated_at_hlc`,
        [id, siteId, type, JSON.stringify({ id, kind: type }), updatedAtHlc],
      ),
    )
  }

  async function fetchSummary(bearer: string): Promise<SyncSummaryResponse> {
    const app = createApp(pool)
    const res = await app.request('/api/v1/sync/summary', {
      headers: { Authorization: `Bearer ${bearer}` },
    })
    expect(res.status).toBe(200)
    return (await res.json()) as SyncSummaryResponse
  }

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    await seedEntity('Patient', randomUUID(), patientOldHlc)
    await seedEntity('Patient', randomUUID(), patientNewHlc)
    await seedEntity('FormDefinition', randomUUID(), formHlc)
  })

  afterAll(async () => {
    await pool?.end()
  })

  it('reports the MAX updated_at_hlc per type and zero purge seq on a fresh site', async () => {
    assertReady(token, 'token')
    const summary = await fetchSummary(token)
    // The later of the two Patient HLCs, not the first inserted or the older one.
    expect(summary.maxHlcByType.Patient).toBe(patientNewHlc)
    expect(summary.maxHlcByType.FormDefinition).toBe(formHlc)
    // Nothing erased on this site → 0, never undefined/NaN (the client's skip-purges guard depends
    // on a finite number).
    expect(summary.maxPurgeSeq).toBe(0)
    expect(typeof summary.serverTime).toBe('string')
  })

  it('omits a kind that has no rows (no Observation was seeded)', async () => {
    const summary = await fetchSummary(token)
    expect(summary.maxHlcByType.Observation).toBeUndefined()
  })

  /**
   * The security oracle. The warehouse identity holds only `warehouse:read`, so
   * `canReadEntityWithRevokes('DataEngineer', [], 'Patient')` is false — the summary must not reveal that Patient
   * rows exist, nor their max HLC. A non-PHI kind (FormDefinition, read permission null) is still
   * visible, proving the endpoint serves the role rather than blanket-filtering. Removing the
   * `canReadEntityWithRevokes` gate in `getSyncSummary` makes `Patient` appear here and fails this test
   * (sabotage-proven).
   */
  it('role-filters the map: a role never sees a kind it may not read', async () => {
    const etlDevice = randomUUID()
    const etl = await bindDeviceToRole(pool, siteId, etlDevice, randomUUID(), 'DataEngineer')
    const summary = await fetchSummary(etl.token)
    expect(summary.maxHlcByType.Patient).toBeUndefined()
    // The Physician (default token) DOES see it — same site, same rows, different role.
    const asPhysician = await fetchSummary(token)
    expect(asPhysician.maxHlcByType.Patient).toBe(patientNewHlc)
    // A kind with a null read permission is visible to that role too — not everything is hidden.
    expect(summary.maxHlcByType.FormDefinition).toBe(formHlc)
  })

  /**
   * The purge cursor rides the summary too, so a no-op cycle can skip the erasure-feed GET. Uses a
   * dedicated site with explicit seqs so `MAX(seq)` is deterministic and not at the mercy of the
   * shared BIGSERIAL's current value.
   */
  it('reports the max entity_purges seq for the site', async () => {
    const purgeSite = `test-site-summary-purge-${Date.now()}-${randomUUID().slice(0, 8)}`
    const purgeDevice = randomUUID()
    await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'SummaryPurge', 'SMP')`, [
      purgeSite,
    ])
    const bound = await bindDeviceToRole(pool, purgeSite, purgeDevice, randomUUID(), 'Physician')
    for (const seq of [4242, 4243]) {
      await pool.query(
        `INSERT INTO entity_purges (seq, site_id, entity_type, entity_id)
           VALUES ($1, $2, 'Patient', $3)`,
        [seq, purgeSite, randomUUID()],
      )
    }
    const app = createApp(pool)
    const res = await app.request('/api/v1/sync/summary', {
      headers: { Authorization: `Bearer ${bound.token}` },
    })
    expect(res.status).toBe(200)
    const summary = (await res.json()) as SyncSummaryResponse
    expect(summary.maxPurgeSeq).toBe(4243)
  })

  /**
   * `GET /sync/status` is reachable on the device bearer alone (`personSessionScope.ts`), because
   * every workstation needs its last sync and the instance identity. The facility-wide counters
   * are an inventory of the establishment's records: only `admin:sync`, only with a verified person
   * session, only for kinds that role may read and this build replicates.
   */
  describe('GET /sync/status — the counters are an admin surface', () => {
    async function fetchStatus(headers: Record<string, string>): Promise<SyncStatusResponse> {
      const res = await createApp(pool).request('/api/v1/sync/status', { headers })
      expect(res.status).toBe(200)
      return (await res.json()) as SyncStatusResponse
    }

    it('a clinical role gets its own sync state and no inventory', async () => {
      const physician = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), 'Physician')
      const status = await fetchStatus(syncAuthHeaders(physician.token, physician.personSession))
      expect(status.siteId).toBe(siteId)
      expect(status).toHaveProperty('lastSyncAt')
      expect(status.entityCounts).toEqual({})
      expect(status.reviewCount).toBe(0)
    })

    it('an administrator device bearer without a person session gets no inventory', async () => {
      const admin = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), 'ItAdmin')
      const bare = await fetchStatus({ Authorization: `Bearer ${admin.token}` })
      expect(bare.entityCounts).toEqual({})
      const forged = await fetchStatus(syncAuthHeaders(admin.token, 'not-a-person-session'))
      expect(forged.entityCounts).toEqual({})
    })

    it('an administrator with a person session gets the counts of replicated kinds', async () => {
      // A kind this build does not replicate: stored, but never counted for anyone.
      await seedEntity('DebugRecord', randomUUID(), hlc('009000000000004', '00001'))
      const admin = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), 'ItAdmin')
      const status = await fetchStatus(syncAuthHeaders(admin.token, admin.personSession))
      expect(status.entityCounts.Patient).toBe(2)
      expect(status.entityCounts.FormDefinition).toBe(1)
      expect(status.entityCounts).not.toHaveProperty('DebugRecord')
    })
  })
})
