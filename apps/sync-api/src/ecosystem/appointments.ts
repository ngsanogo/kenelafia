/**
 * Account appointments across linked establishments: signed-in bookings plus agenda-index rows for
 * linked charts (schedule metadata only). Desk-attached bookings show once; chart reads are audited.
 */
import type pg from 'pg'
import {
  instantToWallClock,
  isTimeZone,
  type AccountAppointment,
  type ManagedStatus,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { decryptField, decryptPayload } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { audit, PORTAL_DEVICE_ID } from './service.js'
import { linkedRecordsOf } from './service/linkedRecords.js'
import { relativeNames } from './profiles.js'

/** How far back the account shows past appointments. */
const PAST_DAYS = 90
/** How many past appointments it shows. */
const PAST_KEPT = 10

const INDEX_STATUS: Record<string, ManagedStatus> = {
  booked: 'booked',
  'checked-in': 'booked',
  completed: 'attended',
  'no-show': 'missed',
  cancelled: 'cancelled',
}

interface Site {
  id: string
  name: string
  config: unknown
}

interface Row extends AccountAppointment {
  /** The appointment it is, to show a booking a desk attached once. */
  appointmentId?: string
}

async function namesOf(client: pg.PoolClient, siteId: string): Promise<Map<string, string>> {
  const { rows } = await client.query<{ user_id: string; name: string }>(
    `SELECT user_id::text AS user_id, name FROM facility_users WHERE site_id = $1`,
    [siteId],
  )
  return new Map(rows.map((r) => [r.user_id, r.name]))
}

async function motivesOf(client: pg.PoolClient, siteId: string): Promise<Map<string, string>> {
  const { rows } = await client.query<{ id: string; payload: Record<string, unknown> }>(
    `SELECT id::text AS id, payload FROM entities WHERE site_id = $1 AND entity_type = 'VisitMotive'`,
    [siteId],
  )
  const keyring = requirePayloadKeyring()
  const out = new Map<string, string>()
  for (const row of rows) {
    const label = decryptPayload(keyring, siteId, row.payload).label
    if (typeof label === 'string') out.set(row.id, label)
  }
  return out
}

/** The site's appointments for the person: their linked chart's and their own bookings. */
async function atSite(
  client: pg.PoolClient,
  site: Site,
  /** Every id the linked records' appointments may carry. */
  patientIds: readonly string[],
  /** The person's bookings here, each with the relative it is for, when it is for one. */
  bookingsFor: ReadonlyMap<string, string | undefined>,
  since: string,
): Promise<Row[]> {
  const names = await namesOf(client, site.id)
  const motives = await motivesOf(client, site.id)
  const base = { siteId: site.id, siteName: site.name }
  const rows: Row[] = []

  if (patientIds.length > 0) {
    const { rows: index } = await client.query<{
      entity_id: string
      practitioner_id: string | null
      start_wall: string
      end_wall: string
      status: string | null
      motive_id: string | null
      deleted: boolean
    }>(
      `SELECT entity_id::text AS entity_id, practitioner_id, start_wall, end_wall, status,
              motive_id::text AS motive_id, deleted
         FROM agenda_index
        WHERE site_id = $1 AND entity_type = 'Appointment' AND subject_id = ANY($2::text[])
          AND start_wall >= $3`,
      [site.id, patientIds, since],
    )
    for (const a of index) {
      const motiveLabel = a.motive_id ? motives.get(a.motive_id) : undefined
      rows.push({
        ...base,
        start: a.start_wall,
        end: a.end_wall,
        clinicianName: names.get(a.practitioner_id ?? '') ?? '',
        ...(motiveLabel ? { motiveLabel } : {}),
        status: a.deleted ? 'cancelled' : (INDEX_STATUS[a.status ?? ''] ?? 'booked'),
        appointmentId: a.entity_id,
      })
    }
  }

  if (bookingsFor.size > 0) {
    const { rows: bookings } = await client.query<{
      id: string
      practitioner_user_id: string
      scheduled_start: string
      scheduled_end: string
      status: string
      motive_id: string | null
      appointment_id: string | null
      manage_token_enc: string | null
    }>(
      `SELECT id::text AS id, practitioner_user_id::text AS practitioner_user_id, scheduled_start,
              scheduled_end, status, motive_id::text AS motive_id, appointment_id::text AS appointment_id,
              manage_token_enc
         FROM online_bookings
        WHERE site_id = $1 AND id = ANY($2::uuid[]) AND scheduled_start >= $3`,
      [site.id, [...bookingsFor.keys()], since],
    )
    const keyring = requirePayloadKeyring()
    for (const b of bookings) {
      const token = b.manage_token_enc ? decryptField(keyring, site.id, b.manage_token_enc) : null
      const shown = b.appointment_id ? rows.find((r) => r.appointmentId === b.appointment_id) : undefined
      if (shown) {
        // The desk attached it and it is the person's chart: the appointment shows, with its link.
        if (token) shown.manageToken = token
        continue
      }
      const motiveLabel = b.motive_id ? motives.get(b.motive_id) : undefined
      const forName = bookingsFor.get(b.id)
      rows.push({
        ...base,
        start: b.scheduled_start,
        end: b.scheduled_end,
        clinicianName: names.get(b.practitioner_user_id) ?? '',
        ...(motiveLabel ? { motiveLabel } : {}),
        status: b.status === 'cancelled' ? 'cancelled' : 'booked',
        ...(token ? { manageToken: token } : {}),
        ...(forName ? { forName } : {}),
      })
    }
  }
  return rows
}

export async function readOwnAppointments(
  pool: pg.Pool,
  personId: string,
): Promise<AccountAppointment[]> {
  const records = await linkedRecordsOf(pool, personId)
  const bookings = await pool.query<{ site_id: string; booking_id: string; profile_id: string | null }>(
    `SELECT site_id, booking_id::text AS booking_id, profile_id::text AS profile_id
       FROM person_bookings WHERE person_id = $1`,
    [personId],
  )
  // A booking made for a relative shows under their name.
  const relatives = bookings.rows.some((b) => b.profile_id)
    ? await relativeNames(pool, personId)
    : new Map<string, string>()
  const siteIds = [...new Set([...records.map((r) => r.siteId), ...bookings.rows.map((r) => r.site_id)])]
  if (siteIds.length === 0) return []
  const { rows: sites } = await pool.query<Site>(
    `SELECT id, name, config FROM sites WHERE id = ANY($1::text[]) AND status = 'active'`,
    [siteIds],
  )

  const upcoming: AccountAppointment[] = []
  const past: AccountAppointment[] = []
  for (const site of sites) {
    const zone = (site.config as { timeZone?: unknown } | null)?.timeZone
    const now = instantToWallClock(Date.now(), isTimeZone(zone) ? zone : 'UTC')
    const since = instantToWallClock(
      Date.now() - PAST_DAYS * 86_400_000,
      isTimeZone(zone) ? zone : 'UTC',
    )
    const linked = records.filter((record) => record.siteId === site.id)
    const here = new Map(
      bookings.rows
        .filter((b) => b.site_id === site.id)
        .map((b) => [b.booking_id, b.profile_id ? relatives.get(b.profile_id) : undefined] as const),
    )
    const rows = await withTenant(pool, site.id, (client) =>
      atSite(
        client,
        site,
        linked.flatMap((record) => record.ids),
        here,
        since,
      ),
    )
    for (const { patientId } of linked) {
      await audit(pool, {
        siteId: site.id,
        userId: personId,
        deviceId: PORTAL_DEVICE_ID,
        action: 'ecosystem.appointments_read',
        targetType: 'Patient',
        targetId: patientId,
      })
    }
    for (const { appointmentId: _shown, ...row } of rows) (row.end >= now ? upcoming : past).push(row)
  }
  upcoming.sort((a, b) => a.start.localeCompare(b.start))
  past.sort((a, b) => b.start.localeCompare(a.start))
  return [...upcoming, ...past.slice(0, PAST_KEPT)]
}
