/**
 * The agenda index: who is busy when, readable without decrypting the facility.
 *
 * Every entity is encrypted under its own keyring, so a free-slot question cannot afford to
 * decrypt every appointment on every request. The function that writes `entities` (`saveEntity`,
 * src/sync/apply.ts) also writes here, in the same transaction, the few clear facts an agenda
 * question needs: practitioner, patient id, wall-clock interval, status, motive id, origin. No
 * name, no motive text, no note.
 *
 * A site whose rows predate the index is indexed on first use ({@link ensureAgendaIndex}), under an
 * advisory lock so two first requests do not both rebuild it. Purges drop the row with the PHI
 * (src/sites/entityPurge.ts); deleting the entity row cascades.
 */
import type pg from 'pg'
import {
  appointmentEnd,
  normalizeLocalDateTime,
  occupiesSlot,
  type BusyInterval,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { decryptPayload } from '../crypto/payloadCrypto.js'

export type AgendaEntityType = 'Appointment' | 'PractitionerUnavailability'

export function isAgendaEntityType(entityType: string): entityType is AgendaEntityType {
  return entityType === 'Appointment' || entityType === 'PractitionerUnavailability'
}

/** One index row, as stored. */
interface AgendaIndexRow {
  entityType: AgendaEntityType
  entityId: string
  practitionerId: string | null
  subjectId: string | null
  start: string
  end: string
  status: string | null
  motiveId: string | null
  origin: string | null
  createdAt: string | null
  deleted: boolean
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function wall(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    return normalizeLocalDateTime(value)
  } catch {
    return null
  }
}

function instant(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return Number.isNaN(Date.parse(value)) ? null : value
}

/**
 * The index row an entity payload yields, or `null` when its interval cannot be placed on a wall
 * clock — a time the agenda itself cannot read occupies nothing, the rule the booking page has
 * always applied.
 */
function agendaRowOf(
  entityType: AgendaEntityType,
  entityId: string,
  payload: Record<string, unknown>,
): AgendaIndexRow | null {
  const deleted = payload.deletedAt != null || payload.del === 1
  if (entityType === 'Appointment') {
    const start = wall(payload.scheduledStart)
    if (!start) return null
    let end: string
    try {
      end = appointmentEnd({
        scheduledStart: start,
        scheduledEnd: typeof payload.scheduledEnd === 'string' ? payload.scheduledEnd : null,
      })
    } catch {
      return null
    }
    if (start >= end) return null
    return {
      entityType,
      entityId,
      practitionerId: text(payload.practitionerId),
      subjectId: text(payload.patientId),
      start,
      end,
      status: text(payload.status),
      motiveId: text(payload.motiveId),
      origin: text(payload.origin),
      createdAt: instant(payload.createdAt),
      deleted,
    }
  }
  const start = wall(payload.start)
  const end = wall(payload.end)
  if (!start || !end || start >= end) return null
  return {
    entityType,
    entityId,
    practitionerId: text(payload.practitionerId),
    subjectId: null,
    start,
    end,
    status: null,
    motiveId: null,
    origin: null,
    createdAt: instant(payload.createdAt),
    deleted,
  }
}

/**
 * Bring one entity's index row in line with the payload just stored. Called by `saveEntity` inside
 * the push transaction, so the row and the index can never disagree.
 */
export async function writeAgendaIndex(
  client: pg.PoolClient,
  siteId: string,
  entityType: AgendaEntityType,
  entityId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const row = agendaRowOf(entityType, entityId, payload)
  if (!row) {
    await client.query(
      'DELETE FROM agenda_index WHERE site_id = $1 AND entity_type = $2 AND entity_id = $3',
      [siteId, entityType, entityId],
    )
    return
  }
  await client.query(
    `INSERT INTO agenda_index
       (site_id, entity_type, entity_id, practitioner_id, subject_id, start_wall, end_wall, status,
        motive_id, origin, created_at, deleted)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (site_id, entity_type, entity_id) DO UPDATE SET
       practitioner_id = EXCLUDED.practitioner_id,
       subject_id = EXCLUDED.subject_id,
       start_wall = EXCLUDED.start_wall,
       end_wall = EXCLUDED.end_wall,
       status = EXCLUDED.status,
       motive_id = EXCLUDED.motive_id,
       origin = EXCLUDED.origin,
       created_at = EXCLUDED.created_at,
       deleted = EXCLUDED.deleted`,
    [
      siteId,
      row.entityType,
      row.entityId,
      row.practitionerId,
      row.subjectId,
      row.start,
      row.end,
      row.status,
      row.motiveId,
      row.origin,
      row.createdAt,
      row.deleted,
    ],
  )
}

/** Drop an entity's index row — its PHI was purged, so the facts it carried go with it. */
export async function dropAgendaIndexRow(
  client: pg.PoolClient,
  siteId: string,
  entityType: string,
  entityId: string,
): Promise<void> {
  if (!isAgendaEntityType(entityType)) return
  await client.query(
    'DELETE FROM agenda_index WHERE site_id = $1 AND entity_type = $2 AND entity_id = $3',
    [siteId, entityType, entityId],
  )
}

/**
 * Make sure the site's index holds every agenda row stored before the index existed. The first
 * caller rebuilds it from `entities` (decrypting, the cost the index exists to pay once) and marks
 * the site; every later call is one indexed read. Takes the TENANT client.
 */
export async function ensureAgendaIndex(client: pg.PoolClient, siteId: string): Promise<void> {
  const built = await client.query<{ agenda_index_built_at: Date | null }>(
    'SELECT agenda_index_built_at FROM site_sync_state WHERE site_id = $1',
    [siteId],
  )
  if (built.rows[0]?.agenda_index_built_at) return
  await client.query("SELECT pg_advisory_xact_lock(hashtext('agenda_index:' || $1))", [siteId])
  await client.query(
    'INSERT INTO site_sync_state (site_id) VALUES ($1) ON CONFLICT (site_id) DO NOTHING',
    [siteId],
  )
  const again = await client.query<{ agenda_index_built_at: Date | null }>(
    'SELECT agenda_index_built_at FROM site_sync_state WHERE site_id = $1',
    [siteId],
  )
  if (again.rows[0]?.agenda_index_built_at) return
  await rebuildAgendaIndex(client, siteId)
  await client.query('UPDATE site_sync_state SET agenda_index_built_at = now() WHERE site_id = $1', [
    siteId,
  ])
}

/** Rebuild the site's index from its stored entities. A row that will not decrypt fails the rebuild. */
async function rebuildAgendaIndex(client: pg.PoolClient, siteId: string): Promise<void> {
  const keyring = requirePayloadKeyring()
  const { rows } = await client.query<{ entity_type: AgendaEntityType; id: string; payload: unknown }>(
    `SELECT entity_type, id, payload FROM entities
      WHERE site_id = $1
        AND entity_type IN ('Appointment', 'PractitionerUnavailability')
        AND purged_at IS NULL`,
    [siteId],
  )
  await client.query('DELETE FROM agenda_index WHERE site_id = $1', [siteId])
  for (const row of rows) {
    const clear = decryptPayload(keyring, siteId, row.payload as Record<string, unknown>)
    if (!clear || typeof clear !== 'object' || Array.isArray(clear)) {
      throw new Error('Agenda entity payload is not an object.')
    }
    await writeAgendaIndex(client, siteId, row.entity_type, row.id, clear)
  }
}

/**
 * The times each of `practitionerIds` is busy between two wall clocks, from the index: every
 * appointment in a status that holds its slot, and every declared unavailability. Half-open,
 * normalised wall-clock intervals.
 */
export async function agendaBusy(
  client: pg.PoolClient,
  siteId: string,
  practitionerIds: readonly string[],
  fromWall: string,
  toWall: string,
  /** An appointment whose own time does not count: the one its patient is moving. */
  exceptAppointmentId?: string,
): Promise<Map<string, BusyInterval[]>> {
  const busy = new Map<string, BusyInterval[]>(practitionerIds.map((id) => [id, []]))
  if (practitionerIds.length === 0) return busy
  await ensureAgendaIndex(client, siteId)
  const { rows } = await client.query<{
    entity_type: AgendaEntityType
    practitioner_id: string | null
    start_wall: string
    end_wall: string
    status: string | null
  }>(
    // An appointment its patient asked to cancel or move no longer holds its old time
    // while the desk has not applied the change: the patient gave it up.
    `SELECT a.entity_type, a.practitioner_id, a.start_wall, a.end_wall, a.status
       FROM agenda_index a
      WHERE a.site_id = $1
        AND NOT a.deleted
        AND a.practitioner_id = ANY($2::text[])
        AND a.start_wall < $4
        AND a.end_wall > $3
        AND a.entity_id IS DISTINCT FROM $5::uuid
        AND NOT EXISTS (
          SELECT 1 FROM patient_actions p
           WHERE p.site_id = a.site_id
             AND p.appointment_id = a.entity_id
             AND p.status IN ('pending', 'claimed')
        )`,
    [siteId, [...practitionerIds], fromWall, toWall, exceptAppointmentId ?? null],
  )
  for (const row of rows) {
    if (row.practitioner_id === null) continue
    if (row.entity_type === 'Appointment' && !occupiesSlot(row.status)) continue
    busy.get(row.practitioner_id)?.push({ start: row.start_wall, end: row.end_wall })
  }
  return busy
}
