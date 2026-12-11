import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import type { PushChangesRequest, WireChange } from '@kenelafia/api-contract'
import { withTenant } from '../db/db.js'
import { applyPushBatch } from './apply.js'
import { assertReady } from '../test/support.js'
import { accountUsername, bootSyncApiFixture, seedFacilityAccount } from './testHelpers.js'
import { SERVER_HLC_DEVICE_ID } from './serverHlc.js'

/**
 * An APPLIED merge that does not advance the entity watermark is re-stamped with a
 * monotonic SERVER HLC, so peers and the warehouse feed (both `updated_at_hlc > $cursor`) re-fetch
 * it. Without the re-stamp, a fresh field on a row another field already bumped applies silently and
 * never replicates (a critical-result acknowledgment stranded on the server + the pushing device).
 *
 * Needs PostgreSQL: this drives the real `applyPushBatch` write path and reads the persisted row.
 */
describe('applyPushBatch — server HLC re-stamp of a stalled merge', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  const author = randomUUID()
  const patientId = randomUUID()

  // Wall-past, adoptable HLCs. H1 < H2 < H3: field A is created at H1, field B is bumped to H3
  // (advancing the entity watermark), then field A is edited at H2 (H1 < H2 < H3) — field A wins
  // its own race but the entity HLC is stale, so the merge applies WITHOUT moving the watermark.
  const H1 = '000000000000100:00001:dev-a'
  const H2 = '000000000000200:00001:dev-a'
  const H3 = '000000000000300:00001:dev-a'

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    await seedFacilityAccount(pool, siteId, author, 'Physician', 'Dr Restamp')
  })

  afterAll(async () => {
    await pool?.end()
  })

  function userBootstrap(): WireChange {
    return {
      changeId: randomUUID(),
      entityType: 'User',
      entityId: author,
      category: 'system',
      op: 'create',
      version: 1,
      baseVersion: null,
      hlc: '000000000000099:00001:dev-a',
      deviceId,
      siteId,
      authorId: author,
      wallClock: '2026-07-05T12:00:00Z',
      changedFields: ['name', 'role'],
      patch: {
        id: author,
        kind: 'User',
        siteId,
        version: 1,
        updatedAtHlc: '000000000000099:00001:dev-a',
        deletedAt: null,
        del: 0,
        name: 'Dr Restamp',
        role: 'Physician',
        username: accountUsername(author),
      },
    }
  }

  function patientCreate(): WireChange {
    return {
      changeId: randomUUID(),
      entityType: 'Patient',
      entityId: patientId,
      category: 'demographic',
      op: 'create',
      version: 1,
      baseVersion: null,
      hlc: H1,
      deviceId,
      siteId,
      authorId: author,
      wallClock: '2026-07-05T12:00:00Z',
      changedFields: ['familyName', 'givenName'],
      patch: {
        id: patientId,
        kind: 'Patient',
        siteId,
        version: 1,
        updatedAtHlc: H1,
        deletedAt: null,
        del: 0,
        familyName: 'Traoré',
        givenName: 'Aminata',
        fieldMeta: {
          familyName: { hlc: H1, deviceId: 'dev-a' },
          givenName: { hlc: H1, deviceId: 'dev-a' },
        },
      },
    }
  }

  // Bumps `givenName` at H3 → the entity watermark advances to H3 the normal way (no server stamp).
  function updateGivenNameHigh(): WireChange {
    return {
      changeId: randomUUID(),
      entityType: 'Patient',
      entityId: patientId,
      category: 'demographic',
      op: 'update',
      version: 2,
      baseVersion: 1,
      hlc: H3,
      deviceId,
      siteId,
      authorId: author,
      wallClock: '2026-07-05T12:00:00Z',
      changedFields: ['givenName'],
      patch: {
        version: 2,
        updatedAtHlc: H3,
        givenName: 'Aminata-Claire',
        fieldMeta: { givenName: { hlc: H3, deviceId: 'dev-a' } },
      },
    }
  }

  // Edits `familyName` at the STALE entity HLC H2 (H1 < H2 < H3): the field wins, the entity HLC does
  // not — the merge applies without advancing the watermark. This is the row that must be re-stamped.
  function updateFamilyNameStale(): WireChange {
    return {
      changeId: randomUUID(),
      entityType: 'Patient',
      entityId: patientId,
      category: 'demographic',
      op: 'update',
      version: 3,
      baseVersion: 2,
      hlc: H2,
      deviceId,
      siteId,
      authorId: author,
      wallClock: '2026-07-05T12:00:00Z',
      changedFields: ['familyName'],
      patch: {
        version: 3,
        updatedAtHlc: H2,
        familyName: 'Traoré-Koné',
        fieldMeta: { familyName: { hlc: H2, deviceId: 'dev-a' } },
      },
    }
  }

  async function push(changes: WireChange[]): Promise<void> {
    const body: PushChangesRequest = { siteId, deviceId, changes }
    const result = await withTenant(pool, siteId, (client) =>
      applyPushBatch(client, siteId, deviceId, body, 'Physician', null),
    )
    for (const r of result.results) {
      expect(r.outcome, `${r.reason ?? ''}`).toBe('applied')
    }
  }

  async function storedWatermark(): Promise<string> {
    return withTenant(pool, siteId, async (client) => {
      const { rows } = await client.query<{ updated_at_hlc: string }>(
        `SELECT updated_at_hlc FROM entities WHERE site_id = $1 AND entity_type = 'Patient' AND id = $2`,
        [siteId, patientId],
      )
      return rows[0].updated_at_hlc
    })
  }

  it('re-stamps a stalled applied merge above the stored watermark so peers re-fetch it', async () => {
    assertReady(pool, 'pool')

    await push([userBootstrap(), patientCreate()])
    await push([updateGivenNameHigh()])
    // The normal bump path used the client HLC verbatim — NO server stamp when the entity advances.
    expect(await storedWatermark()).toBe(H3)

    await push([updateFamilyNameStale()])
    const afterStale = await storedWatermark()

    // The field applied AND the watermark moved — to a server stamp strictly above H3.
    expect(afterStale.endsWith(`:${SERVER_HLC_DEVICE_ID}`)).toBe(true)
    expect(afterStale > H3).toBe(true)

    // The concrete re-replication guarantee: a peer whose pull cursor sits at the OLD watermark (H3)
    // now sees the row again. Without the re-stamp the row kept H3 and `updated_at_hlc > H3` returned it
    // to nobody — the applied edit never left the server.
    const reoffered = await withTenant(pool, siteId, async (client) => {
      const { rows } = await client.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM entities
           WHERE site_id = $1 AND entity_type = 'Patient' AND id = $2 AND updated_at_hlc > $3`,
        [siteId, patientId, H3],
      )
      return Number(rows[0].n)
    })
    expect(reoffered).toBe(1)
  })
})
