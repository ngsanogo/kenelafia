import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import type { PushChangesRequest, WireChange } from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { withTenant } from '../db/db.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { requirePayloadKeyring } from '../config.js'
import { erasePatientSubject } from '../sites/entityPurge.js'
import {
  accountUsername,
  bootSyncApiFixture,
  syncAuthHeaders,
  TEST_AUTHOR,
} from '../sync/testHelpers.js'
import { agendaBusy, ensureAgendaIndex } from './agendaIndex.js'

interface IndexRow {
  entity_type: string
  practitioner_id: string | null
  subject_id: string | null
  start_wall: string
  end_wall: string
  status: string | null
  deleted: boolean
}

describe('agenda index (PostgreSQL integration)', () => {
  let pool: pg.Pool
  let token: string
  let personSession: string
  const siteId = `test-site-agenda-${randomUUID().slice(0, 8)}`
  const deviceId = randomUUID()
  const practitionerId = randomUUID()
  let hlcCounter = 0

  /** A strictly increasing HLC, so every push in this file is newer than the last. */
  function nextHlc(): string {
    hlcCounter++
    return `${String(1_000_000 + hlcCounter).padStart(15, '0')}:00000:dev-agenda`
  }

  async function push(changes: WireChange[]): Promise<void> {
    const body: PushChangesRequest = { siteId, deviceId, changes }
    const res = await createApp(pool).request('/api/v1/sync/push', {
      method: 'POST',
      headers: syncAuthHeaders(token, personSession, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    })
    const out = (await res.json()) as { acked: string[] }
    expect(res.status, JSON.stringify(out)).toBe(200)
    expect(out.acked).toEqual(changes.map((c) => c.changeId))
  }

  function change(
    entityType: 'User' | 'Appointment' | 'PractitionerUnavailability',
    entityId: string,
    version: number,
    fields: Record<string, unknown>,
  ): WireChange {
    const hlc = nextHlc()
    return {
      changeId: randomUUID(),
      entityType,
      entityId,
      category: entityType === 'User' ? 'system' : entityType === 'Appointment' ? 'clinical' : 'config',
      op: version === 1 ? 'create' : 'update',
      version,
      baseVersion: version === 1 ? null : version - 1,
      hlc,
      deviceId,
      siteId,
      authorId: TEST_AUTHOR,
      wallClock: '2026-10-11T08:00:00Z',
      changedFields: Object.keys(fields),
      patch: {
        id: entityId,
        kind: entityType,
        siteId,
        version,
        updatedAtHlc: hlc,
        createdAt: '2026-10-11T08:00:00.000Z',
        deletedAt: null,
        del: 0,
        ...fields,
      },
    }
  }

  async function indexRow(entityId: string): Promise<IndexRow | undefined> {
    const { rows } = await pool.query<IndexRow>(
      `SELECT entity_type, practitioner_id, subject_id, start_wall, end_wall, status, deleted
         FROM agenda_index WHERE site_id = $1 AND entity_id = $2`,
      [siteId, entityId],
    )
    return rows[0]
  }

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId })
    pool = boot.pool
    token = boot.token
    personSession = boot.personSession
    await push([
      change('User', TEST_AUTHOR, 1, {
        name: 'Physician',
        role: 'Physician',
        username: accountUsername(TEST_AUTHOR),
      }),
    ])
  })

  afterAll(async () => {
    await pool.end()
  })

  it('follows an appointment from booking to move to cancellation, without its free text', async () => {
    const appointmentId = randomUUID()
    const patientId = randomUUID()
    await push([
      change('Appointment', appointmentId, 1, {
        patientId,
        practitionerId,
        programId: 'general-medicine',
        scheduledStart: '2026-11-02T09:00:00',
        scheduledEnd: '2026-11-02T09:20:00',
        status: 'booked',
        reason: 'SECRET-REASON',
      }),
    ])
    expect(await indexRow(appointmentId)).toEqual({
      entity_type: 'Appointment',
      practitioner_id: practitionerId,
      subject_id: patientId,
      start_wall: '2026-11-02T09:00:00',
      end_wall: '2026-11-02T09:20:00',
      status: 'booked',
      deleted: false,
    })
    const raw = await pool.query('SELECT * FROM agenda_index WHERE site_id = $1', [siteId])
    expect(JSON.stringify(raw.rows)).not.toContain('SECRET-REASON')

    await push([
      change('Appointment', appointmentId, 2, {
        scheduledStart: '2026-11-03T10:00:00',
        scheduledEnd: '2026-11-03T10:30:00',
      }),
    ])
    expect(await indexRow(appointmentId)).toMatchObject({
      start_wall: '2026-11-03T10:00:00',
      end_wall: '2026-11-03T10:30:00',
      status: 'booked',
    })

    await push([change('Appointment', appointmentId, 3, { status: 'cancelled' })])
    expect(await indexRow(appointmentId)).toMatchObject({ status: 'cancelled', deleted: false })
  })

  it('reports occupying appointments and declared leave as busy, and not a cancelled visit', async () => {
    const otherPractitioner = randomUUID()
    const booked = randomUUID()
    const cancelled = randomUUID()
    const leave = randomUUID()
    await push([
      change('Appointment', booked, 1, {
        patientId: randomUUID(),
        practitionerId: otherPractitioner,
        programId: 'general-medicine',
        scheduledStart: '2026-11-09T08:00:00',
        scheduledEnd: '2026-11-09T08:30:00',
        status: 'checked-in',
      }),
      change('Appointment', cancelled, 1, {
        patientId: randomUUID(),
        practitionerId: otherPractitioner,
        programId: 'general-medicine',
        scheduledStart: '2026-11-09T09:00:00',
        scheduledEnd: '2026-11-09T09:30:00',
        status: 'cancelled',
      }),
      change('PractitionerUnavailability', leave, 1, {
        practitionerId: otherPractitioner,
        start: '2026-11-09T14:00:00',
        end: '2026-11-11T00:00:00',
        reason: 'leave',
      }),
    ])
    const busy = await withTenant(pool, siteId, (client) =>
      agendaBusy(client, siteId, [otherPractitioner], '2026-11-09T00:00:00', '2026-11-10T00:00:00'),
    )
    expect(busy.get(otherPractitioner)?.sort((a, b) => a.start.localeCompare(b.start))).toEqual([
      { start: '2026-11-09T08:00:00', end: '2026-11-09T08:30:00' },
      { start: '2026-11-09T14:00:00', end: '2026-11-11T00:00:00' },
    ])
  })

  it('indexes, on first use, the agenda rows a site stored before the index existed', async () => {
    const legacyId = randomUUID()
    const payload = encryptPayload(requirePayloadKeyring(), siteId, {
      id: legacyId,
      kind: 'Appointment',
      siteId,
      del: 0,
      patientId: randomUUID(),
      practitionerId,
      scheduledStart: '2026-11-20T11:00:00.000Z',
      status: 'booked',
    })
    await withTenant(pool, siteId, async (client) => {
      await client.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
         VALUES ($1, $2, 'Appointment', $3, 1, '000000000000001:00000:legacy')`,
        [legacyId, siteId, JSON.stringify(payload)],
      )
      await client.query('UPDATE site_sync_state SET agenda_index_built_at = NULL WHERE site_id = $1', [
        siteId,
      ])
    })
    expect(await indexRow(legacyId)).toBeUndefined()

    await withTenant(pool, siteId, (client) => ensureAgendaIndex(client, siteId))

    // A legacy `…Z` start reads as the wall clock it shows, and a row without an end holds 30 minutes.
    expect(await indexRow(legacyId)).toMatchObject({
      start_wall: '2026-11-20T11:00:00',
      end_wall: '2026-11-20T11:30:00',
      status: 'booked',
    })
    const built = await pool.query<{ agenda_index_built_at: Date | null }>(
      'SELECT agenda_index_built_at FROM site_sync_state WHERE site_id = $1',
      [siteId],
    )
    expect(built.rows[0]?.agenda_index_built_at).not.toBeNull()
  })

  it('forgets a patient’s appointments when the patient is erased', async () => {
    const patientId = randomUUID()
    const appointmentId = randomUUID()
    await push([
      change('Appointment', appointmentId, 1, {
        patientId,
        practitionerId,
        programId: 'general-medicine',
        scheduledStart: '2026-11-25T15:00:00',
        scheduledEnd: '2026-11-25T15:30:00',
        status: 'booked',
      }),
    ])
    expect(await indexRow(appointmentId)).toMatchObject({ subject_id: patientId })

    await withTenant(pool, siteId, (client) =>
      erasePatientSubject(client, siteId, patientId, new Date()),
    )

    expect(await indexRow(appointmentId)).toBeUndefined()
  })
})
