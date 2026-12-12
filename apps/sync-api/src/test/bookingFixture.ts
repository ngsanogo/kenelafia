import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { addIsoDays, DEFAULT_BOOKING_POLICY } from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { writeAgendaIndex } from '../agenda/agendaIndex.js'

/**
 * A facility config whose public page takes bookings. A facility that never saved a policy does
 * not: tests that book say so here.
 */
export function bookableSiteConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { timeZone: 'UTC', ...extra, booking: { ...DEFAULT_BOOKING_POLICY, enabled: true } }
}

/** Encrypted booking fixtures (motives and agendas) like a workstation push. */
/** Weekdays 08:00–18:00 so tomorrow always has an open slot. */
const OPEN_EVERY_DAY = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
  weekday,
  start: '08:00',
  end: '18:00',
}))

export async function storeConfigEntity(
  pool: pg.Pool,
  siteId: string,
  kind: 'VisitMotive' | 'PractitionerAgenda' | 'Tariff' | 'Consent',
  id: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const payload = encryptPayload(requirePayloadKeyring(), siteId, {
    id,
    kind,
    siteId,
    del: 0,
    ...fields,
  })
  await withTenant(pool, siteId, (client) =>
    client.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
       VALUES ($1, $2, $3, $4, 1, '000000000000001:00000:server')
       ON CONFLICT (site_id, entity_type, id) DO UPDATE SET payload = EXCLUDED.payload`,
      [id, siteId, kind, JSON.stringify(payload)],
    ),
  )
}

/** The record a merge leaves behind: deleted, and pointing at the one that absorbed it. */
export async function storeMergedPatient(
  pool: pg.Pool,
  siteId: string,
  id: string,
  mergedInto: string,
): Promise<void> {
  const payload = { id, kind: 'Patient', siteId, del: 1, mergedInto }
  await withTenant(pool, siteId, (client) =>
    client.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, deleted_at)
       VALUES ($1, $2, 'Patient', $3, 1, '000000000000001:00000:server', now())
       ON CONFLICT (site_id, entity_type, id)
         DO UPDATE SET payload = EXCLUDED.payload, deleted_at = EXCLUDED.deleted_at`,
      [id, siteId, JSON.stringify(encryptPayload(requirePayloadKeyring(), siteId, payload))],
    ),
  )
}

export function storeMotive(
  pool: pg.Pool,
  siteId: string,
  id: string,
  fields: Partial<{
    label: string
    durationMinutes: number
    audience: 'public' | 'returning' | 'staff'
    practitionerIds: string[]
    instructions: string
    tariffId: string
    sortOrder: number
    active: boolean
  }> = {},
): Promise<void> {
  return storeConfigEntity(pool, siteId, 'VisitMotive', id, {
    label: 'Consultation',
    durationMinutes: 30,
    audience: 'public',
    sortOrder: 0,
    active: true,
    ...fields,
  })
}

export function storeAgenda(
  pool: pg.Pool,
  siteId: string,
  practitionerId: string,
  fields: Partial<{
    onlineBookable: boolean
    acceptsNewPatients: boolean
    specialty: string
    languages: string[]
    stepMinutes: number
    weekly: { weekday: number; start: string; end: string; motiveIds?: string[] }[]
  }> = {},
): Promise<void> {
  return storeConfigEntity(pool, siteId, 'PractitionerAgenda', randomUUID(), {
    practitionerId,
    onlineBookable: true,
    acceptsNewPatients: true,
    stepMinutes: 30,
    weekly: OPEN_EVERY_DAY,
    ...fields,
  })
}

/**
 * One bookable clinician (daily agenda + public 30-minute motive). Returns the motive id.
 */
export async function seedBookableClinician(
  pool: pg.Pool,
  siteId: string,
  practitionerId: string,
): Promise<string> {
  const motiveId = randomUUID()
  await storeMotive(pool, siteId, motiveId)
  await storeAgenda(pool, siteId, practitionerId)
  return motiveId
}

export function utcDayAt(days: number, hhmm: string): string {
  return `${addIsoDays(new Date().toISOString().slice(0, 10), days)}T${hhmm}:00`
}

export async function storeIndexedAppointment(
  pool: pg.Pool,
  siteId: string,
  id: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const payload = { id, kind: 'Appointment', siteId, del: 0, ...fields }
  await withTenant(pool, siteId, async (client) => {
    await client.query(
      `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
       VALUES ($1, $2, 'Appointment', $3, 1, '000000000000001:00000:server')
       ON CONFLICT (site_id, entity_type, id) DO UPDATE SET payload = EXCLUDED.payload`,
      [id, siteId, JSON.stringify(encryptPayload(requirePayloadKeyring(), siteId, payload))],
    )
    await writeAgendaIndex(client, siteId, 'Appointment', id, payload)
  })
}
