import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { assertReady } from '../test/support.js'
import { pullEntityRows, purgeFeedPage } from './service.js'
import { requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import {
  bindDeviceToRole,
  bootSyncApiFixture,
  seedSignedInSite,
  syncAuthHeaders,
} from './testHelpers.js'

describe('sync API (PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteId = `test-site-${Date.now()}-${randomUUID().slice(0, 8)}`
  // Unique per run — see sync/testHelpers.ts and the former sync.test.ts deviceId note.
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    personSession = boot.personSession
  })

  afterAll(async () => {
    await pool?.end()
  })

  /**
   * A pull must never answer "here is everything" while quietly leaving a row out.
   *
   * A decrypt that returned null on failure, filtered away by the caller, would let an unreadable
   * row — tampered ciphertext, wrong key, or cleartext left by a bug — disappear from the response
   * with a 200 OK. The client has no way to distinguish that from a complete page: it caches the
   * gap, and `nextSinceHlc` moves past the row, so it is never offered again. A patient's allergy
   * going missing in silence is a clinical risk; a failed pull the clinician can see is not.
   */
  it('FAILS the pull when a stored row will not decrypt, instead of dropping it silently', async () => {
    assertReady(token, 'token')
    const app = createApp(pool)
    const ghostId = '00000000-0000-4000-8000-0000000000f1'

    // A cleartext row, exactly as the pre-server would have written it.
    await withTenant(pool, siteId, (client) =>
      client.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
         VALUES ($1, $2, 'Patient', $3, 1, $4)
         ON CONFLICT (site_id, entity_type, id) DO UPDATE SET payload = EXCLUDED.payload`,
        [
          ghostId,
          siteId,
          JSON.stringify({ id: ghostId, kind: 'Patient', familyName: 'Fantôme' }),
          `009999999999999:00000:${deviceId}`,
        ],
      ),
    )

    const res = await app.request('/api/v1/sync/entities/Patient', {
      headers: syncAuthHeaders(token, personSession),
    })

    expect(res.status).toBe(500)
    const body = (await res.json()) as { title?: string }
    expect(body.title).toMatch(/decrypt/i)

    // Clean up: the row would otherwise break every later pull in this shared database.
    await withTenant(pool, siteId, (client) =>
      client.query('DELETE FROM entities WHERE site_id = $1 AND id = $2', [siteId, ghostId]),
    )
  })

  /**
   * The purge feed must order by NUMERIC seq, not the `seq::text` output alias. A lexical order
   * inverts at a power-of-ten boundary ('1000' < '999'), and under the LIMIT that makes the cursor
   * SKIP a purge: an erased entity would never reach the workstation, and the subject's PHI would
   * survive on it. Seeded with explicit seq straddling the boundary so it is deterministic, not
   * dependent on the shared DB's current sequence value.
   */
  it('orders the purge feed by numeric seq across a power-of-ten boundary, never lexically (#355)', async () => {
    const feedSite = `test-site-feed355-${Date.now()}`
    await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'Feed355', 'F35')`, [
      feedSite,
    ])
    try {
      for (const seq of [999, 1000, 1001]) {
        await pool.query(
          `INSERT INTO entity_purges (seq, site_id, entity_type, entity_id)
           VALUES ($1, $2, 'Patient', $3)`,
          [seq, feedSite, randomUUID()],
        )
      }
      // since=998, limit=2 → the two SMALLEST seq strictly above 998 are 999 and 1000, in order.
      // A lexical sort would return [1000, 1001] and never surface 999.
      const page = await purgeFeedPage(pool, feedSite, 998, 2)
      expect(page.purges.map((p) => p.seq)).toEqual([999, 1000])
    } finally {
      await pool.query('DELETE FROM entity_purges WHERE site_id = $1', [feedSite])
      await pool.query('DELETE FROM sites WHERE id = $1', [feedSite])
    }
  })

  /**
   * The pull page order must be TOTAL and deterministic, not "ordered by hlc and then
   * however the heap happens to sit". Two rows that share an `updated_at_hlc` (which only a client
   * FORGING duplicate stamps can produce — HLCs are unique by construction) must come back in a
   * fixed order, decided by `id`. Without the `, id` tiebreaker PostgreSQL returns them in heap
   * order (verified: insertion order, arbitrary); with it, `id`-ascending regardless of insertion.
   */
  it('orders a page deterministically by (updated_at_hlc, id) when stamps tie (#352)', async () => {
    const tiedHlc = `009000000000001:00001:${deviceId}`
    // Inserted in a NON-id order on purpose (ff, 11, 88): heap order ≠ id order, so the assertion
    // below only holds because of the tiebreaker.
    const ids = [
      'ffffffff-0000-4000-8000-0000000000e1',
      '11111111-0000-4000-8000-0000000000e2',
      '88888888-0000-4000-8000-0000000000e3',
    ]
    try {
      await withTenant(pool, siteId, async (client) => {
        for (const id of ids) {
          await client.query(
            `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
             VALUES ($1, $2, 'StockItem', '{}'::jsonb, 1, $3)`,
            [id, siteId, tiedHlc],
          )
        }
      })
      const rows = await pullEntityRows(pool, siteId, 'StockItem', undefined, 500)
      const tied = rows.filter((r) => r.updated_at_hlc === tiedHlc).map((r) => r.id)
      expect(tied).toEqual([...ids].sort())
    } finally {
      await withTenant(pool, siteId, (client) =>
        client.query('DELETE FROM entities WHERE site_id = $1 AND entity_type = $2', [
          siteId,
          'StockItem',
        ]),
      )
    }
  })

  /** The read side must refuse too: a boundary enforced on one side only still leaks. */
  it.each([
    { role: 'Physician', receives: 'the whole visit', sealedContent: true },
    { role: 'TechnicalSupport', receives: 'a stub without its sealed content', sealedContent: false },
  ])('a sensitive visit pulled by a $role arrives as $receives', async ({ role, sealedContent }) => {
    const facility = await seedSignedInSite(pool)
    const reader = await bindDeviceToRole(pool, facility.siteId, randomUUID(), randomUUID(), role)
    const encounterId = randomUUID()
    const sealed = encryptPayload(requirePayloadKeyring(), facility.siteId, {
      id: encounterId,
      kind: 'Encounter',
      siteId: facility.siteId,
      patientId: randomUUID(),
      sensitive: true,
      version: 1,
      updatedAtHlc: '000000000000001:00001:sns',
      del: 0,
      enc: { v: 1, iv: 'iv-sealed', ct: 'ct-sealed', alg: 'AES-GCM' },
    })
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
       VALUES ($1, $2, 'Encounter', $3, 1, '000000000000001:00001:sns')`,
      [encounterId, facility.siteId, JSON.stringify(sealed)],
    )

    const res = await createApp(pool).request('/api/v1/sync/entities/Encounter', {
      headers: syncAuthHeaders(reader.token, reader.personSession),
    })
    const { entities } = (await res.json()) as { entities: { id: string; enc?: unknown }[] }

    expect(res.status).toBe(200)
    expect(entities.map((e) => e.id)).toEqual([encounterId])
    expect(entities[0].enc !== undefined).toBe(sealedContent)
  })

  it('a support pull of an observation tied to a sensitive visit arrives without its seal', async () => {
    const facility = await seedSignedInSite(pool)
    const reader = await bindDeviceToRole(
      pool,
      facility.siteId,
      randomUUID(),
      randomUUID(),
      'TechnicalSupport',
    )
    const encounterId = randomUUID()
    const observationId = randomUUID()
    const seal = { v: 1, iv: 'iv-obs', ct: 'ct-obs', alg: 'AES-GCM' }
    const write = async (id: string, kind: string, body: Record<string, unknown>) => {
      const sealed = encryptPayload(requirePayloadKeyring(), facility.siteId, body)
      await pool.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
         VALUES ($1, $2, $3, $4, 1, '000000000000002:00001:sns')`,
        [id, facility.siteId, kind, JSON.stringify(sealed)],
      )
    }
    await write(encounterId, 'Encounter', {
      id: encounterId,
      kind: 'Encounter',
      siteId: facility.siteId,
      sensitive: true,
      version: 1,
      del: 0,
    })
    await write(observationId, 'Observation', {
      id: observationId,
      kind: 'Observation',
      siteId: facility.siteId,
      encounterId,
      note: 'must-not-leave',
      version: 1,
      del: 0,
      enc: seal,
    })

    const res = await createApp(pool).request('/api/v1/sync/entities/Observation', {
      headers: syncAuthHeaders(reader.token, reader.personSession),
    })
    const { entities } = (await res.json()) as {
      entities: { id: string; enc?: unknown; note?: string; encounterId?: string }[]
    }

    expect(res.status).toBe(200)
    const row = entities.find((entity) => entity.id === observationId)
    expect(row?.encounterId).toBe(encounterId)
    expect(row?.enc).toBeUndefined()
    expect(row?.note).toBeUndefined()

    // The same holds when the workstation asks for what the server merged (ADR 0007).
    for (const kind of ['Encounter', 'Observation']) {
      const merged = await createApp(pool).request(`/api/v1/sync/entities/${kind}?sinceSeq=0&merged=1`, {
        headers: syncAuthHeaders(reader.token, reader.personSession),
      })
      const text = await merged.text()
      expect(merged.status).toBe(200)
      expect(text).toContain(kind === 'Encounter' ? encounterId : observationId)
      expect(text).not.toContain('must-not-leave')
      expect(text).not.toContain('ct-obs')
    }
  })

  it('never sends merged fields to a workstation that pulls by clock', async () => {
    const facility = await seedSignedInSite(pool)
    const id = randomUUID()
    const sealed = encryptPayload(requirePayloadKeyring(), facility.siteId, {
      id,
      kind: 'Observation',
      siteId: facility.siteId,
      note: 'would-be-stored-in-clear',
      version: 1,
      del: 0,
      fieldMeta: { note: { hlc: '000000000000003:00001:clk', deviceId: 'clk' } },
      enc: { v: 1, iv: 'iv-clk', ct: 'ct-clk', alg: 'AES-GCM' },
    })
    await pool.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
       VALUES ($1, $2, 'Observation', $3, 1, '000000000000003:00001:clk')`,
      [id, facility.siteId, JSON.stringify(sealed)],
    )
    const ask = async (query: string) => {
      const res = await createApp(pool).request(`/api/v1/sync/entities/Observation${query}`, {
        headers: syncAuthHeaders(facility.token, facility.personSession),
      })
      return res.text()
    }
    expect(await ask('?merged=1')).not.toContain('would-be-stored-in-clear')
    expect(await ask('?sinceSeq=0')).not.toContain('would-be-stored-in-clear')
    expect(await ask('?sinceSeq=0&merged=1')).toContain('would-be-stored-in-clear')
  })

  it('refuses to pull a non-replicated entity kind', async () => {
    assertReady(token, 'token')
    const app = createApp(pool)
    const res = await app.request('/api/v1/sync/entities/DebugRecord', {
      headers: syncAuthHeaders(token, personSession),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { errors?: { field: string }[] }
    expect(body.errors?.[0]?.field).toBe('entityType')
  })
})
