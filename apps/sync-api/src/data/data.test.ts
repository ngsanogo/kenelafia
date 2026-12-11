import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { createApp } from '../app.js'
import { enrollRateLimiter } from '../runtime/rateLimit.js'
import {
  bindDeviceToRole,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
  TEST_ENROLL_SECRET,
  TEST_MAIN_USER,
} from '../sync/testHelpers.js'

/**
 * `/api/v1/data` — the warehouse extraction feed, PostgreSQL integration.
 *
 * Drives the REAL product path end to end: a full-fidelity push (`/sync/push`) → server
 * storage → the data feed serves the decrypted domain fields, while the WORKSTATION pull for the
 * same rows still strips to clearKeys + `enc`. Hand-inserted rows would only prove the feed reads
 * what we planted (test the composition, not each half).
 *
 * Every test owns a facility, so a count, a page or a journal row is exactly what that test made.
 */

/** Stamps are fixed instants in the past, so a cursor between two rows is the same on every run. */
const STAMP_ORIGIN_MS = Date.parse('2026-07-30T09:00:00.000Z')
const WALL_CLOCK = '2026-07-30T09:00:00.000Z'
/** The workstation-disk envelope, opaque to the server. */
const SEALED = { iv: 'aaa', ct: 'bbb' }
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
/** A well-formed stamp, for the composite cursors of the refusal cases to be malformed around. */
const STAMP = '001785402000000:00000:node'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

// Each test enrolls its own workstations; the per-address enrolment budget (30 a minute) is module
// state, so it starts full for every test instead of running out for whichever comes last.
beforeEach(() => {
  enrollRateLimiter.reset()
})

afterAll(async () => {
  await pool.end()
})

interface FeedFacility {
  siteId: string
  deviceId: string
  token: string
  personSession: string
  /** The headless ETL identity (DataEngineer) on its own enrolled device. */
  etl: { userId: string; token: string; personSession: string }
}

interface FeedPage {
  entities: {
    id: string
    payload: Record<string, unknown>
    updatedAtHlc: string
    serverUpdatedAt: string
    changeSeq: number
  }[]
  nextSince?: string
  hasMore: boolean
}

/** The serialized HLC `offsetMs` after the origin, as the facility's workstation stamps it. */
const stampAt = (f: FeedFacility, offsetMs: number, counter = 0): string =>
  `${String(STAMP_ORIGIN_MS + offsetMs).padStart(15, '0')}:${String(counter).padStart(5, '0')}:${f.deviceId}`

/** One `create` the facility's signed-in clinician pushes. */
function change(
  f: FeedFacility,
  entity: {
    entityType: string
    entityId: string
    category: string
    updatedAtHlc: string
    changedFields: string[]
    fields: Record<string, unknown>
  },
): Record<string, unknown> {
  return {
    changeId: randomUUID(),
    siteId: f.siteId,
    deviceId: f.deviceId,
    authorId: TEST_MAIN_USER,
    wallClock: WALL_CLOCK,
    op: 'create',
    version: 1,
    baseVersion: null,
    entityType: entity.entityType,
    entityId: entity.entityId,
    category: entity.category,
    hlc: entity.updatedAtHlc,
    changedFields: entity.changedFields,
    patch: {
      id: entity.entityId,
      kind: entity.entityType,
      siteId: f.siteId,
      version: 1,
      updatedAtHlc: entity.updatedAtHlc,
      ...entity.fields,
    },
  }
}

/** Pushes through the real route; a refused change would leave the test short of its rows. */
async function push(f: FeedFacility, changes: Record<string, unknown>[]): Promise<void> {
  const res = await createApp(pool).request('/api/v1/sync/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...syncAuthHeaders(f.token, f.personSession) },
    body: JSON.stringify({ siteId: f.siteId, deviceId: f.deviceId, changes }),
  })
  const body = (await res.json()) as { results: { outcome: string; reason?: string }[] }
  expect(res.status).toBe(200)
  expect(body.results).toHaveLength(changes.length)
  expect(body.results.filter((r) => r.outcome !== 'applied')).toEqual([])
}

/**
 * A facility of its own: a workstation signed in as a Physician that has pushed its user bootstrap
 * (the self-vouching `User` create every later change needs), and an ETL device.
 */
async function feedFacility(): Promise<FeedFacility> {
  const site = await seedSignedInSite(pool)
  const etlUserId = randomUUID()
  const etl = await bindDeviceToRole(pool, site.siteId, randomUUID(), etlUserId, 'DataEngineer')
  const f = { ...site, etl: { ...etl, userId: etlUserId } }
  await push(f, [
    change(f, {
      entityType: 'User',
      entityId: TEST_MAIN_USER,
      category: 'system',
      updatedAtHlc: stampAt(f, 0),
      changedFields: ['name', 'role'],
      fields: { name: 'Main Physician', role: 'Physician' },
    }),
  ])
  return f
}

/** A sealed patient as the workstation pushes it: FULL fields beside `enc` (wire shape). */
function patientChange(
  f: FeedFacility,
  id: string,
  n: number,
  updatedAtHlc: string,
): Record<string, unknown> {
  return change(f, {
    entityType: 'Patient',
    entityId: id,
    category: 'demographic',
    updatedAtHlc,
    changedFields: ['family', 'given', 'readableId'],
    fields: {
      readableId: `CSK-26000${n + 1}`,
      family: `Feed-Diallo-${n}`,
      given: ['Awa'],
      phone: '00760000',
      enc: SEALED,
    },
  })
}

/** `count` patients, the n-th stamped (n + 1) seconds after the origin: their ids in feed order. */
async function pushPatients(f: FeedFacility, count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => randomUUID())
  await push(
    f,
    ids.map((id, n) => patientChange(f, id, n, stampAt(f, 1000 * (n + 1)))),
  )
  return ids
}

/** An Art. 17 erasure as the store records it: the row stubbed and flagged, the order queued. */
async function purge(f: FeedFacility, patientId: string): Promise<number> {
  await pool.query(
    `UPDATE entities SET purged_at = now(), payload = $3
      WHERE site_id = $1 AND entity_type = 'Patient' AND id = $2`,
    [f.siteId, patientId, JSON.stringify({ id: patientId, kind: 'Patient' })],
  )
  const inserted = await pool.query<{ seq: string }>(
    `INSERT INTO entity_purges (site_id, entity_type, entity_id)
      VALUES ($1, 'Patient', $2) RETURNING seq::text AS seq`,
    [f.siteId, patientId],
  )
  return Number(inserted.rows[0].seq)
}

const get = (path: string, headers: Record<string, string>) => createApp(pool).request(path, { headers })

const asEtl = (f: FeedFacility) => ({ Authorization: `Bearer ${f.etl.token}` })

const entitiesUrl = (params: Record<string, string>) =>
  `/api/v1/data/entities?${new URLSearchParams(params).toString()}`

async function feedPage(f: FeedFacility, params: Record<string, string>): Promise<FeedPage> {
  const res = await get(entitiesUrl(params), asEtl(f))
  expect(res.status).toBe(200)
  return (await res.json()) as FeedPage
}

const idsOf = (page: FeedPage) => page.entities.map((e) => e.id)

describe('data extraction API (PostgreSQL integration)', () => {
  it('serves FULL decrypted domain fields to the ETL role, without the enc envelope', async () => {
    const f = await feedFacility()
    const ids = await pushPatients(f, 3)

    const res = await get(entitiesUrl({ kind: 'Patient' }), asEtl(f))

    const body = (await res.json()) as FeedPage
    expect(res.status).toBe(200)
    expect(body.entities).toEqual(
      ids.map((id, n) => ({
        id,
        payload: expect.objectContaining({ family: `Feed-Diallo-${n}`, given: ['Awa'] }),
        updatedAtHlc: stampAt(f, 1000 * (n + 1)),
        serverUpdatedAt: expect.stringMatching(ISO_INSTANT),
        changeSeq: expect.any(Number),
      })),
    )
    expect(body.entities.some((e) => 'enc' in e.payload)).toBe(false)
    expect(body.nextSince).toBe(String(body.entities[2].changeSeq))
  })

  it('the WORKSTATION pull for the same rows still strips to clearKeys + enc', async () => {
    const f = await feedFacility()
    const ids = await pushPatients(f, 3)

    const res = await get('/api/v1/sync/entities/Patient', syncAuthHeaders(f.token, f.personSession))

    const body = (await res.json()) as { entities: Record<string, unknown>[] }
    expect(res.status).toBe(200)
    expect(body.entities.map(({ id, readableId, enc }) => ({ id, readableId, enc }))).toEqual(
      ids.map((id, n) => ({ id, readableId: `CSK-26000${n + 1}`, enc: SEALED })),
    )
    expect(body.entities.some((e) => 'family' in e)).toBe(false)
    expect(body.entities.some((e) => 'phone' in e)).toBe(false)
  })

  it('paginates in the order the changes were accepted, to exhaustion', async () => {
    const f = await feedFacility()
    const [first, second, third] = await pushPatients(f, 3)

    const page1 = await feedPage(f, { kind: 'Patient', limit: '2' })
    const page2 = await feedPage(f, { kind: 'Patient', limit: '2', since: page1.nextSince! })

    expect(idsOf(page1)).toEqual([first, second])
    expect(page1.hasMore).toBe(true)
    expect(page1.nextSince).toMatch(/^\d+$/)
    // The rest, and only the rest: the cursor is strict.
    expect(idsOf(page2)).toEqual([third])
    expect(page2.hasMore).toBe(false)
  })

  it('walks past the tenth change in number order, each row once', async () => {
    // Ordered as text, 10 comes before 9: the walk then serves rows twice, out of order.
    const f = await feedFacility()
    const ids = await pushPatients(f, 11)

    const served: string[] = []
    let since: string | undefined
    for (let n = 0; n < 10; n += 1) {
      const page = await feedPage(f, { kind: 'Patient', limit: '4', ...(since ? { since } : {}) })
      served.push(...idsOf(page))
      since = page.nextSince ?? since
      if (!page.hasMore) break
    }

    expect(served).toEqual(ids)
  })

  /**
   * THE loss of ADR 0006, on this feed. A record's stamp is its author's clock at the time of
   * writing: a workstation that was offline sends it after the warehouse has passed it. Paged by
   * stamp, the feed never served it, and the warehouse saw a clean end of stream.
   */
  it('serves a change sent late, whose stamp the warehouse has already passed', async () => {
    const f = await feedFacility()
    await pushPatients(f, 2)
    const drained = await feedPage(f, { kind: 'Patient', limit: '1000' })
    // Written half a second after the origin, before both patients above; sent only now.
    const late = randomUUID()
    await push(f, [patientChange(f, late, 7, stampAt(f, 500))])

    const resumed = await feedPage(f, { kind: 'Patient', since: drained.nextSince! })

    expect(idsOf(resumed)).toEqual([late])
  })

  it('serves an edit again, however old its stamp, once the server has merged it', async () => {
    const f = await feedFacility()
    const [patient] = await pushPatients(f, 2)
    const drained = await feedPage(f, { kind: 'Patient', limit: '1000' })
    // The first patient's phone, changed offline after its creation (1 s) but before the second
    // patient (2 s), and sent after both were served: it wins, and its stamp is behind the cursor.
    await push(f, [
      {
        ...change(f, {
          entityType: 'Patient',
          entityId: patient,
          category: 'demographic',
          updatedAtHlc: stampAt(f, 1500),
          changedFields: ['phone'],
          fields: { phone: '00111111', enc: SEALED },
        }),
        op: 'update',
        version: 2,
        baseVersion: 1,
      },
    ])

    const resumed = await feedPage(f, { kind: 'Patient', since: drained.nextSince! })

    expect(idsOf(resumed)).toEqual([patient])
    expect(resumed.entities[0].payload.phone).toBe('00111111')
    // Of two copies of one record, the later number is the newer one: a warehouse that keeps every
    // copy can tell which to read, even where the stamps cannot.
    const before = drained.entities.find((e) => e.id === patient)!
    expect(resumed.entities[0].changeSeq).toBeGreaterThan(before.changeSeq)
  })

  it('never drops a row when two share one updated_at_hlc across a page boundary', async () => {
    // `updated_at_hlc` is chosen by the client and not unique: under the clock order a page
    // boundary between two equal stamps once skipped the second row for good.
    const f = await feedFacility()
    const [earlier] = await pushPatients(f, 1)
    const twins = [randomUUID(), randomUUID()]
    // IDENTICAL on both rows — the whole point.
    const colliding = stampAt(f, 20_000, 90)
    await push(
      f,
      twins.map((id, n) => patientChange(f, id, n + 1, colliding)),
    )

    // Ground truth first: one unpaginated read must hold all three. If the push itself refused the
    // duplicate stamp, this fails here and the test is measuring the wrong thing.
    const whole = await feedPage(f, { kind: 'Patient', limit: '1000' })
    // Then the feed one row at a time, so a boundary lands INSIDE the colliding pair.
    const page1 = await feedPage(f, { kind: 'Patient', limit: '1' })
    const page2 = await feedPage(f, { kind: 'Patient', limit: '1', since: page1.nextSince! })
    const page3 = await feedPage(f, { kind: 'Patient', limit: '1', since: page2.nextSince! })
    const page4 = await feedPage(f, { kind: 'Patient', limit: '1', since: page3.nextSince! })

    expect(idsOf(whole)).toEqual([earlier, ...twins])
    // Every row once, in order, then a clean end: nothing lost, nothing served twice.
    expect([page1, page2, page3, page4].map(idsOf)).toEqual([[earlier], [twins[0]], [twins[1]], []])
    expect(page4.hasMore).toBe(false)
  })

  it('hands an incremental pipeline a resume cursor even when the stream is drained', async () => {
    // A cursor returned only on a full page would leave a pipeline that caught up with nothing to
    // store for tomorrow and no way to build one.
    const f = await feedFacility()
    await pushPatients(f, 2)

    const drained = await feedPage(f, { kind: 'Patient', limit: '1000' })
    const resumed = await feedPage(f, { kind: 'Patient', since: drained.nextSince! })

    expect(drained.hasMore).toBe(false)
    expect(drained.nextSince).toBeTruthy()
    // Resuming from it yields nothing new — and still no cursor, because there is no row to name.
    expect(resumed.entities).toHaveLength(0)
    expect(resumed.hasMore).toBe(false)
    expect(resumed.nextSince).toBeUndefined()
  })

  it.each([
    ['a bare stamp', (f: FeedFacility) => stampAt(f, 1500)],
    ['a stamp and a row id', (f: FeedFacility) => `${stampAt(f, 1500)}|${randomUUID()}`],
  ])('starts again from the first change on a cursor of the clock order (%s)', async (_form, cursor) => {
    // What a warehouse loaded in that order may lack a change sent late: one full pass brings
    // it back, and the cursor it returns is a number.
    const f = await feedFacility()
    const ids = await pushPatients(f, 2)

    const page = await feedPage(f, { kind: 'Patient', since: cursor(f) })

    expect(idsOf(page)).toEqual(ids)
    expect(page.nextSince).toMatch(/^\d+$/)
  })

  it('refuses the feed to a clinical role, which holds patient:read but not warehouse:read', async () => {
    const f = await feedFacility()

    const res = await get(entitiesUrl({ kind: 'Patient' }), { Authorization: `Bearer ${f.token}` })

    expect(res.status).toBe(403)
  })

  it('refuses the workstation pull to the ETL role, which holds warehouse:read but not patient:read', async () => {
    const f = await feedFacility()

    const res = await get(
      '/api/v1/sync/entities/Patient',
      syncAuthHeaders(f.etl.token, f.etl.personSession),
    )

    expect(res.status).toBe(403)
  })

  /**
   * The administrator holds `data:export` (the in-app export of one record), which must not open
   * the facility's entire identified corpus: this mount needs `warehouse:read`, which only
   * `DataEngineer` has.
   */
  it('refuses the feed to the administrator, who holds data:export but not warehouse:read', async () => {
    const f = await feedFacility()
    const admin = await bindDeviceToRole(pool, f.siteId, randomUUID(), randomUUID(), 'ItAdmin')
    const asAdmin = { Authorization: `Bearer ${admin.token}` }

    const feed = await get(entitiesUrl({ kind: 'Patient' }), asAdmin)
    const summary = await get('/api/v1/data/summary', asAdmin)

    expect(feed.status, 'ItAdmin must not reach the warehouse feed').toBe(403)
    expect(summary.status, 'ItAdmin must not reach the feed summary').toBe(403)
  })

  it('refuses an enrolled device with no bound user — an anonymous bulk read must be impossible', async () => {
    const f = await feedFacility()
    const enrolled = await createApp(pool).request('/api/v1/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
      body: JSON.stringify({
        siteId: f.siteId,
        siteName: 'CSCOM Test',
        codePrefix: 'CSK',
        deviceId: randomUUID(),
      }),
    })
    const anonymous = ((await enrolled.json()) as { token: string }).token

    const feed = await get(entitiesUrl({ kind: 'Patient' }), { Authorization: `Bearer ${anonymous}` })

    expect(enrolled.status).toBe(200)
    expect(feed.status).toBe(403)
  })

  it('journals every served page in access_audit WITH its tamper digest (§5, fail-closed)', async () => {
    const f = await feedFacility()
    await pushPatients(f, 1)

    const res = await get(entitiesUrl({ kind: 'Patient' }), asEtl(f))

    // One page, one journal row, naming the ETL user and carrying its digest sibling
    // (same transaction).
    const journal = await pool.query<{ user_id: string; has_digest: boolean }>(
      `SELECT a.user_id, EXISTS (SELECT 1 FROM access_audit_digest d WHERE d.id = a.id) AS has_digest
         FROM access_audit a
        WHERE a.site_id = $1 AND a.target_type = 'DataFeed'`,
      [f.siteId],
    )
    expect(res.status).toBe(200)
    expect(journal.rows).toEqual([{ user_id: f.etl.userId, has_digest: true }])
  })

  /**
   * `/summary` and `/purges` are journalled although they carry no payload. `/purges` names the patients a facility was ordered to erase and `/summary` is the
   * reconnaissance a bulk read opens with — §5 asks who looked at what, and both are reads of the
   * record's shape by a named identity. Read per target_type so the three routes cannot be
   * satisfied by each other's rows (an existence assertion over a shared store
   * proves nothing about the code under test).
   */
  it('journals the summary and purge reads too, each under its own target type', async () => {
    const f = await feedFacility()

    const summary = await get('/api/v1/data/summary', asEtl(f))
    const purges = await get('/api/v1/data/purges', asEtl(f))

    // One row each, neither borrowing the payload route's `DataFeed`, both naming the ETL user and
    // carrying their digest like every other journalled read.
    const journal = await pool.query<{ target_type: string; user_id: string; has_digest: boolean }>(
      `SELECT a.target_type, a.user_id,
              EXISTS (SELECT 1 FROM access_audit_digest d WHERE d.id = a.id) AS has_digest
         FROM access_audit a
        WHERE a.site_id = $1 AND a.target_type IN ('DataFeed', 'DataFeedSummary', 'DataFeedPurges')
        ORDER BY a.target_type`,
      [f.siteId],
    )
    expect(summary.status).toBe(200)
    expect(purges.status).toBe(200)
    expect(journal.rows).toEqual([
      { target_type: 'DataFeedPurges', user_id: f.etl.userId, has_digest: true },
      { target_type: 'DataFeedSummary', user_id: f.etl.userId, has_digest: true },
    ])
  })

  it('serves the observation with its clinical content — the whole point of the feed', async () => {
    const f = await feedFacility()
    const [patientId] = await pushPatients(f, 1)
    const observationId = randomUUID()
    await push(f, [
      change(f, {
        entityType: 'Observation',
        entityId: observationId,
        category: 'clinical',
        updatedAtHlc: stampAt(f, 5000),
        changedFields: ['conceptCode', 'value'],
        fields: {
          patientId,
          effectiveDateTime: '2026-07-30T10:00:00.000Z',
          conceptCode: 'temperature',
          value: { kind: 'quantity', value: 38.2, unit: 'Cel' },
          enc: SEALED,
        },
      }),
    ])

    const page = await feedPage(f, { kind: 'Observation' })

    expect(page.entities).toEqual([
      expect.objectContaining({
        id: observationId,
        payload: expect.objectContaining({
          conceptCode: 'temperature',
          value: { kind: 'quantity', value: 38.2, unit: 'Cel' },
          patientId,
        }),
      }),
    ])
  })

  it('excludes purged rows from the feed and serves their ids on the purge feed instead', async () => {
    const f = await feedFacility()
    const [kept, erased] = await pushPatients(f, 2)
    const seq = await purge(f, erased)

    const feed = await feedPage(f, { kind: 'Patient' })
    const purges = await get('/api/v1/data/purges?since=0&limit=1000', asEtl(f))

    const purgeBody = (await purges.json()) as { purges: { seq: number; entityId: string }[] }
    expect(idsOf(feed)).toEqual([kept])
    expect(purges.status).toBe(200)
    expect(purgeBody.purges).toEqual([expect.objectContaining({ seq, entityId: erased })])
  })

  it('summary reports per-kind volumetry and the purge head, leaving purged rows out', async () => {
    // Three patients stored, the newest erased: a count of 3, or the erased row's stamp as the
    // maximum, is the purge-exclusion regression this guards against.
    const f = await feedFacility()
    const [, , newest] = await pushPatients(f, 3)
    const purgeHead = await purge(f, newest)

    const res = await get('/api/v1/data/summary', asEtl(f))

    const body = (await res.json()) as {
      entityKinds: { kind: string; rowCount: number; tombstoneCount: number; maxUpdatedAtHlc: string }[]
      purgeHead: number
    }
    expect(res.status).toBe(200)
    expect(body.entityKinds).toContainEqual({
      kind: 'Patient',
      rowCount: 2,
      tombstoneCount: 0,
      maxUpdatedAtHlc: stampAt(f, 2000),
    })
    expect(body.purgeHead).toBe(purgeHead)
  })

  it.each([
    [
      'an entity cursor that is neither a number nor a stamp',
      entitiesUrl({ kind: 'Patient', since: 'not-an-hlc' }),
    ],
    ['a negative entity cursor', entitiesUrl({ kind: 'Patient', since: '-1' })],
    ['an entity cursor that is not a whole number', entitiesUrl({ kind: 'Patient', since: '1.5' })],
    ['a purge cursor that is not a number', '/api/v1/data/purges?since=NaN'],
    [
      'a composite cursor whose tiebreaker is not a UUID',
      entitiesUrl({ kind: 'Patient', since: `${STAMP}|nope` }),
    ],
    [
      'a composite cursor with two separators',
      entitiesUrl({ kind: 'Patient', since: `${STAMP}|${randomUUID()}|x` }),
    ],
  ])('refuses %s instead of restarting from the beginning', async (_cursor, path) => {
    const f = await feedFacility()

    const res = await get(path, asEtl(f))

    expect(res.status).toBe(400)
  })

  it('refuses an entity kind that does not exist', async () => {
    const f = await feedFacility()

    const res = await get(entitiesUrl({ kind: 'NotAKind' }), asEtl(f))

    expect(res.status).toBe(400)
  })
})
