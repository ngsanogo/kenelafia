import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  compareServerIdentity,
  type PushChangesRequest,
  type PushChangesResponse,
  type ServerIdentity,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import {
  bindDeviceToRole,
  openTestPool,
  seedSignedInSite,
  syncAuthHeaders,
  TEST_AUTHOR,
  TEST_ENROLL_SECRET,
} from '../sync/testHelpers.js'

/**
 * INSTANCE IDENTITY — proving the server can admit it moved backwards.
 *
 * The defect this closes is silent by construction: a workstation acks a change and never offers it
 * again, so anything the server loses afterwards exists only on that workstation, with no error to
 * notice. The restore case is the quiet one — the device token is inside the dump, so authentication
 * still succeeds and the sync badge goes green against a server that has travelled back in time.
 *
 * The decisive test is the restore one: without it the whole feature is a theory. It restores a real
 * snapshot of the real tables rather than mutating the counter, because mutating the counter would
 * test the assertion, not the mechanism.
 */
let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

type Facility = Awaited<ReturnType<typeof seedSignedInSite>>
type WireChange = PushChangesRequest['changes'][number]

/**
 * A facility of its own with a signed-in workstation, whose author is a known `User`: without that
 * entity every push parks as `unknown_author` and is never counted. The `User` is seeded as a row,
 * not pushed, so the facility starts at zero accepted changes.
 */
async function newFacility(): Promise<Facility> {
  const facility = await seedSignedInSite(pool)
  await pool.query(
    `INSERT INTO entities (site_id, entity_type, id, payload, updated_at_hlc, version)
     VALUES ($1, 'User', $2, $3, '1:0:seed', 1)`,
    [facility.siteId, TEST_AUTHOR, JSON.stringify({ role: 'Physician' })],
  )
  return facility
}

/** What the workstation reads on every sync: the facility's epoch and accepted-change count. */
async function status(facility: Facility): Promise<ServerIdentity> {
  const res = await createApp(pool).request('/api/v1/sync/status', {
    headers: { Authorization: `Bearer ${facility.token}` },
  })
  expect(res.status).toBe(200)
  return (await res.json()) as ServerIdentity
}

/** One patient create under fresh ids, so two calls never dedup against each other. */
function patientCreate(facility: Facility, tick: number): WireChange {
  const entityId = randomUUID()
  // Well-formed fixed-width HLC (15:5), plausibly in the past: a mis-padded stamp would be parked
  // as `implausible_hlc` and never reach the counter.
  const hlc = `${String(1750000000000 + tick * 1000).padStart(15, '0')}:00000:${facility.deviceId}`
  return {
    changeId: randomUUID(),
    entityType: 'Patient',
    entityId,
    category: 'demographic',
    op: 'create',
    version: 1,
    baseVersion: null,
    hlc,
    deviceId: facility.deviceId,
    siteId: facility.siteId,
    authorId: TEST_AUTHOR,
    wallClock: '2026-07-18T10:00:00Z',
    changedFields: ['familyName'],
    patch: {
      id: entityId,
      kind: 'Patient',
      siteId: facility.siteId,
      version: 1,
      updatedAtHlc: hlc,
      deletedAt: null,
      del: 0,
      familyName: `Sidibé-${tick}`,
    },
  }
}

/** A colleague's workstation in the same facility, signed in like the first one. */
async function colleagueOf(facility: Facility): Promise<Facility> {
  const deviceId = randomUUID()
  const signedIn = await bindDeviceToRole(pool, facility.siteId, deviceId, randomUUID(), 'Physician')
  return { siteId: facility.siteId, deviceId, ...signedIn }
}

async function push(facility: Facility, change: WireChange): Promise<PushChangesResponse> {
  const body: PushChangesRequest = {
    siteId: facility.siteId,
    deviceId: facility.deviceId,
    changes: [change],
  }
  const res = await createApp(pool).request('/api/v1/sync/push', {
    method: 'POST',
    headers: syncAuthHeaders(facility.token, facility.personSession, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify(body),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as PushChangesResponse
}

async function enrollAnotherWorkstation(facility: Facility): Promise<Partial<ServerIdentity>> {
  const res = await createApp(pool).request('/api/v1/enroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET },
    body: JSON.stringify({
      siteId: facility.siteId,
      siteName: 'CSCOM Test',
      codePrefix: 'CSK',
      deviceId: randomUUID(),
      deviceLabel: 'Poste identité',
    }),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as Partial<ServerIdentity>
}

interface Backup {
  received: unknown[]
  state: { accepted_changes: number }
  devices: { id: string; accepted_changes: number }[]
}

/**
 * Last night's backup of what the identity lives in: whole rows as PostgreSQL wrote them, and each
 * workstation's count.
 */
async function backUp(facility: Facility): Promise<Backup> {
  const { rows } = await pool.query<Backup>(
    `SELECT (SELECT coalesce(json_agg(r), '[]'::json) FROM sync_received r WHERE r.site_id = $1) AS received,
            (SELECT row_to_json(s) FROM site_sync_state s WHERE s.site_id = $1) AS state,
            (SELECT coalesce(json_agg(json_build_object('id', d.id, 'accepted_changes', d.accepted_changes)), '[]'::json)
               FROM devices d WHERE d.site_id = $1) AS devices`,
    [facility.siteId],
  )
  return rows[0]
}

/** Restore that backup: whatever the server accepted after it is gone. */
async function restore(facility: Facility, backup: Backup): Promise<void> {
  await pool.query('DELETE FROM sync_received WHERE site_id = $1', [facility.siteId])
  await pool.query(
    'INSERT INTO sync_received SELECT * FROM json_populate_recordset(NULL::sync_received, $1)',
    [JSON.stringify(backup.received)],
  )
  await pool.query('DELETE FROM site_sync_state WHERE site_id = $1', [facility.siteId])
  await pool.query(
    'INSERT INTO site_sync_state SELECT * FROM json_populate_record(NULL::site_sync_state, $1)',
    [JSON.stringify(backup.state)],
  )
  for (const device of backup.devices) {
    await pool.query('UPDATE devices SET accepted_changes = $2 WHERE id = $1', [
      device.id,
      device.accepted_changes,
    ])
  }
}

describe('server instance identity', () => {
  it('answers a new facility with a non-empty epoch and no accepted change', async () => {
    const facility = await newFacility()

    const identity = await status(facility)

    expect(identity.siteEpoch).toEqual(expect.any(String))
    expect(identity.siteEpoch).not.toHaveLength(0)
    expect(identity.acceptedChanges).toBe(0)
  })

  it('keeps the epoch and counts one more change after an accepted push', async () => {
    const facility = await newFacility()
    const before = await status(facility)

    await push(facility, patientCreate(facility, 1))
    const after = await status(facility)

    expect(after.siteEpoch).toBe(before.siteEpoch)
    expect(after.acceptedChanges).toBe(1)
  })

  it('does not count a replayed change: a duplicate never inflates the count', async () => {
    const facility = await newFacility()
    const change = patientCreate(facility, 2)
    await push(facility, change)
    const before = await status(facility)

    const replay = await push(facility, change)
    const after = await status(facility)

    expect(replay.results[0]?.outcome).toBe('duplicate')
    expect(before.acceptedChanges).toBe(1)
    expect(after.acceptedChanges).toBe(before.acceptedChanges)
  })

  it('answers the same identity on enrolment as on status', async () => {
    const facility = await newFacility()
    await push(facility, patientCreate(facility, 1))

    const enrolled = await enrollAnotherWorkstation(facility)
    const current = await status(facility)

    expect(enrolled.siteEpoch).toBe(current.siteEpoch)
    expect(enrolled.acceptedChanges).toBe(current.acceptedChanges)
    expect(current.acceptedChanges).toBe(1)
  })

  /**
   * THE ONE THAT MATTERS. Every other test here would still pass on a server that could not survive
   * the scenario the feature exists for.
   */
  it('reports a lower count after a restore, and the contract calls it a rollback', async () => {
    const facility = await newFacility()
    await push(facility, patientCreate(facility, 3))
    const backup = await backUp(facility)
    // A day of work happens after the backup — writes the establishment believes are safe.
    await push(facility, patientCreate(facility, 4))
    await push(facility, patientCreate(facility, 5))
    // What the workstation last OBSERVED, and therefore what it remembers. This is the value the
    // rollback has to fall below; remembering the pre-work value instead would prove nothing.
    const observed = await status(facility)
    const remembered = {
      siteEpoch: observed.siteEpoch,
      maxAcceptedChanges: observed.acceptedChanges,
    }

    await restore(facility, backup)
    const afterRestore = await status(facility)

    expect(remembered.maxAcceptedChanges).toBeGreaterThan(backup.state.accepted_changes)
    // The epoch is UNCHANGED — which is exactly why the epoch alone could never catch this.
    expect(afterRestore.siteEpoch).toBe(remembered.siteEpoch)
    expect(afterRestore.acceptedChanges).toBe(backup.state.accepted_changes)
    expect(afterRestore.acceptedChanges).toBeLessThan(remembered.maxAcceptedChanges)
    expect(compareServerIdentity(remembered, afterRestore)).toBe('rollback')
  })

  it('reads a wiped and re-provisioned facility as replaced, not merely as a rollback', async () => {
    const facility = await newFacility()
    await push(facility, patientCreate(facility, 1))
    const before = await status(facility)
    const remembered = {
      siteEpoch: before.siteEpoch,
      maxAcceptedChanges: before.acceptedChanges,
    }

    // `demo:clean` in miniature: the sync state is destroyed and minted afresh under the same id.
    await pool.query('DELETE FROM site_sync_state WHERE site_id = $1', [facility.siteId])
    const after = await status(facility)

    expect(after.siteEpoch).not.toBe(remembered.siteEpoch)
    expect(compareServerIdentity(remembered, after)).toBe('replaced')
  })
})

/** The facility's last change number, read from the database. */
async function lastNumber(facility: Facility): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    'SELECT max(change_seq)::text AS n FROM entities WHERE site_id = $1',
    [facility.siteId],
  )
  return Number(rows[0]?.n)
}

describe('a restored server cannot hide what it lost (ADR 0020)', () => {
  it('answers a push with the counts that include its own changes', async () => {
    const facility = await newFacility()

    const answer = await push(facility, patientCreate(facility, 1))
    const current = await status(facility)

    expect(answer).toMatchObject({
      siteEpoch: current.siteEpoch,
      acceptedChanges: 1,
      deviceAcceptedChanges: 1,
    })
    expect(current.deviceAcceptedChanges).toBe(1)
  })

  it('counts the changes of each workstation apart', async () => {
    const facility = await newFacility()
    const colleague = await colleagueOf(facility)

    await push(colleague, patientCreate(colleague, 1))
    await push(colleague, patientCreate(colleague, 2))
    await push(facility, patientCreate(facility, 3))

    expect(await status(facility)).toMatchObject({ acceptedChanges: 3, deviceAcceptedChanges: 1 })
    expect(await status(colleague)).toMatchObject({ acceptedChanges: 3, deviceAcceptedChanges: 2 })
  })

  it('shows a workstation what a restore lost, after a colleague pushed the count back up', async () => {
    const facility = await newFacility()
    const colleague = await colleagueOf(facility)
    await push(facility, patientCreate(facility, 1))
    const backup = await backUp(facility)
    // The last push before the disk was lost: the workstation records the counts it answered.
    const answer = await push(facility, patientCreate(facility, 2))
    const remembered = {
      siteEpoch: String(answer.siteEpoch),
      maxAcceptedChanges: Number(answer.acceptedChanges),
      maxDeviceAcceptedChanges: Number(answer.deviceAcceptedChanges),
    }

    await restore(facility, backup)
    // The colleague syncs first and brings the facility's count back to where it was.
    await push(colleague, patientCreate(colleague, 3))
    const after = await status(facility)

    expect(after.acceptedChanges).toBe(remembered.maxAcceptedChanges)
    // The facility's count alone sees nothing; this workstation's own count does.
    const { maxDeviceAcceptedChanges: _own, ...facilityOnly } = remembered
    expect(compareServerIdentity(facilityOnly, after)).toBe('ok')
    expect(after.deviceAcceptedChanges).toBeLessThan(remembered.maxDeviceAcceptedChanges)
    expect(compareServerIdentity(remembered, after)).toBe('rollback')
  })

  it('never gives a change number twice, even after a restore', async () => {
    const facility = await newFacility()
    await push(facility, patientCreate(facility, 1))
    const backup = await backUp(facility)
    await push(facility, patientCreate(facility, 2))
    // How far a workstation's cursor had read before the loss.
    const cursor = await lastNumber(facility)

    await restore(facility, backup)
    // A restore takes minutes; here, the database clock passes the last number given.
    await pool.query(
      `DO $$ BEGIN
         WHILE floor(extract(epoch FROM clock_timestamp()) * 1000) <= ${cursor} LOOP
           PERFORM pg_sleep(0.001);
         END LOOP;
       END $$`,
    )
    const late = patientCreate(facility, 3)
    const answer = await push(facility, late)
    const pulled = await createApp(pool).request(`/api/v1/sync/entities/Patient?sinceSeq=${cursor}`, {
      headers: syncAuthHeaders(facility.token, facility.personSession),
    })

    expect(answer.results[0]?.outcome).toBe('applied')
    expect(await lastNumber(facility)).toBeGreaterThan(cursor)
    expect(pulled.status).toBe(200)
    const { entities } = (await pulled.json()) as { entities: { id: string }[] }
    expect(entities.map((e) => e.id)).toEqual([late.entityId])
  })
})
