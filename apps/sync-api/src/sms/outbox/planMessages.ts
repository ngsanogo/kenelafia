import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  instantToWallClock,
  offerKey,
  plannedReminders,
  reminderKey,
  RECALL_INTERVAL_DAYS,
  wallClockToInstant,
  type RecallItem,
  type RecallResult,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../../config.js'
import { decryptField } from '../../crypto/payloadCrypto.js'
import { chartContacts } from './chartContacts.js'
import { PLAN_AHEAD_HOURS, phoneDigest, plan, type SiteSms } from './shared.js'

/** A booking's confirmation, due now. Returns its id when it was planned. */
export async function planConfirmation(
  client: pg.PoolClient,
  site: SiteSms,
  booking: { id: string; start: string; practitionerId: string; phone: string },
): Promise<string | null> {
  return plan(client, site, {
    kind: 'confirmation',
    dedupeKey: `conf:${booking.id}`,
    bookingId: booking.id,
    appointmentStart: booking.start,
    practitionerId: booking.practitionerId,
    plannedFor: new Date(),
    phone: booking.phone,
  })
}

/** The number a patient typed when booking: where the booking's own texts go. */
export async function bookingPhone(
  client: pg.PoolClient,
  siteId: string,
  bookingId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ identity_enc: string }>(
    `SELECT identity_enc FROM online_bookings WHERE site_id = $1 AND id = $2`,
    [siteId, bookingId],
  )
  const clear = rows[0] ? decryptField(requirePayloadKeyring(), siteId, rows[0].identity_enc) : null
  const phone = clear ? (JSON.parse(clear) as { phone?: unknown }).phone : undefined
  return typeof phone === 'string' && phone.trim() !== '' ? phone : null
}

/** Move confirmation keyed by booking + new start; stale if agenda no longer matches. */
export async function planMoveConfirmation(
  client: pg.PoolClient,
  site: SiteSms,
  move: {
    bookingId: string
    appointmentId?: string
    start: string
    practitionerId: string
    phone: string
  },
): Promise<string | null> {
  return plan(client, site, {
    kind: 'confirmation',
    dedupeKey: `move:${move.bookingId}:${move.start}`,
    bookingId: move.bookingId,
    ...(move.appointmentId ? { appointmentId: move.appointmentId } : {}),
    appointmentStart: move.start,
    practitionerId: move.practitionerId,
    plannedFor: new Date(),
    phone: move.phone,
  })
}

/** Desk-applied moves: plan only after agenda_index matches `new_start` (2-day lookback). */
export async function planAppliedMoves(
  client: pg.PoolClient,
  site: SiteSms,
  now: Date,
): Promise<number> {
  const nowWall = instantToWallClock(now.getTime(), site.timeZone)
  const { rows } = await client.query<{
    booking_id: string
    appointment_id: string
    new_start: string
    practitioner_id: string
  }>(
    `SELECT a.booking_id::text AS booking_id, a.appointment_id::text AS appointment_id, a.new_start,
            a.practitioner_id::text AS practitioner_id
       FROM patient_actions a
       JOIN agenda_index i
         ON i.site_id = a.site_id AND i.entity_type = 'Appointment' AND i.entity_id = a.appointment_id
      WHERE a.site_id = $1 AND a.kind = 'move' AND a.status = 'applied'
        AND a.decided_at > $2::timestamptz - interval '2 days'
        AND a.new_start > $3
        AND i.start_wall = a.new_start AND i.status = 'booked' AND NOT i.deleted`,
    [site.siteId, now.toISOString(), nowWall],
  )
  let planned = 0
  for (const row of rows) {
    const phone = await bookingPhone(client, site.siteId, row.booking_id)
    if (!phone) continue
    const id = await planMoveConfirmation(client, site, {
      bookingId: row.booking_id,
      appointmentId: row.appointment_id,
      start: row.new_start,
      practitionerId: row.practitioner_id,
      phone,
    })
    if (id) planned += 1
  }
  return planned
}

/** Offer SMS; dropped if `earlier_wanted_at` cleared or visit time changed. */
export async function planOffer(
  client: pg.PoolClient,
  site: SiteSms,
  offer: {
    bookingId: string
    appointmentId?: string
    start: string
    practitionerId: string
    offerStart: string
    phone: string
  },
): Promise<string | null> {
  return plan(client, site, {
    kind: 'offer',
    dedupeKey: offerKey(offer.bookingId, offer.offerStart),
    bookingId: offer.bookingId,
    ...(offer.appointmentId ? { appointmentId: offer.appointmentId } : {}),
    appointmentStart: offer.start,
    practitionerId: offer.practitionerId,
    offerStart: offer.offerStart,
    plannedFor: new Date(),
    phone: offer.phone,
  })
}

/** Desk recalls: consent, phone, opt-out, and {@link RECALL_INTERVAL_DAYS} window; one outcome per item. */
export async function planRecalls(
  client: pg.PoolClient,
  site: SiteSms,
  items: readonly RecallItem[],
  now: Date,
): Promise<RecallResult[]> {
  const contacts = await chartContacts(
    client,
    site.siteId,
    items.map((item) => item.patientId),
  )
  const { rows: recent } = await client.query<{ subject_id: string }>(
    `SELECT DISTINCT subject_id FROM sms_messages
      WHERE site_id = $1 AND kind = 'recall' AND subject_id = ANY($2::text[])
        AND created_at > $3::timestamptz - make_interval(days => $4)`,
    [site.siteId, contacts.ids, now.toISOString(), RECALL_INTERVAL_DAYS],
  )
  const recalled = new Set(recent.map((row) => contacts.of(row.subject_id).personId))
  const day = now.toISOString().slice(0, 10)
  const results: RecallResult[] = []
  for (const item of items) {
    const answer = (outcome: RecallResult['outcome']) => results.push({ ...item, outcome })
    const { personId, consents, phone } = contacts.of(item.patientId)
    if (!consents) {
      answer('no_consent')
      continue
    }
    if (!phone) {
      answer('no_phone')
      continue
    }
    // One recall per patient in the window, even when several follow-ups are due at once.
    if (recalled.has(personId)) {
      answer('recent')
      continue
    }
    const optedOut = await client.query(
      `SELECT 1 FROM phone_rules WHERE site_id = $1 AND phone_hash = $2 AND rule = 'opt_out'`,
      [site.siteId, phoneDigest(site.siteId, phone, site.callingCode)],
    )
    if ((optedOut.rowCount ?? 0) > 0) {
      answer('opted_out')
      continue
    }
    await plan(client, site, {
      kind: 'recall',
      dedupeKey: `recall:${personId}:${day}`,
      subjectId: personId,
      plannedFor: now,
      phone,
    })
    recalled.add(personId)
    answer('planned')
  }
  return results
}

/** An administrator's test message to a number of their choice, due now. */
export async function planTest(
  client: pg.PoolClient,
  site: SiteSms,
  phone: string,
): Promise<string | null> {
  return plan(client, site, {
    kind: 'test',
    dedupeKey: `test:${randomUUID()}`,
    plannedFor: new Date(),
    phone,
  })
}

/** Plan the reminders of one site's visits in the next two days. Returns how many were new. */
export async function planSiteReminders(
  client: pg.PoolClient,
  site: SiteSms,
  now: Date,
): Promise<number> {
  const nowWall = instantToWallClock(now.getTime(), site.timeZone)
  const until = instantToWallClock(now.getTime() + PLAN_AHEAD_HOURS * 3_600_000, site.timeZone)
  const keyring = requirePayloadKeyring()
  let planned = 0
  const remind = async (
    subject: string,
    start: string,
    phone: string,
    ids: { bookingId?: string; appointmentId?: string; practitionerId?: string },
  ) => {
    for (const reminder of plannedReminders(start, site.settings.leadHours, nowWall)) {
      const id = await plan(client, site, {
        kind: 'reminder',
        dedupeKey: reminderKey(subject, reminder.lead, start),
        appointmentStart: start,
        plannedFor: new Date(wallClockToInstant(reminder.sendAt, site.timeZone)),
        phone,
        ...ids,
      })
      if (id) planned += 1
    }
  }

  const bookings = await client.query<{
    id: string
    scheduled_start: string
    practitioner_user_id: string
    identity_enc: string
  }>(
    `SELECT id::text AS id, scheduled_start, practitioner_user_id::text AS practitioner_user_id, identity_enc
       FROM online_bookings
      WHERE site_id = $1 AND status IN ('booked', 'claimed') AND sms_reminders
        AND scheduled_start > $2 AND scheduled_start <= $3`,
    [site.siteId, nowWall, until],
  )
  for (const row of bookings.rows) {
    const clear = decryptField(keyring, site.siteId, row.identity_enc)
    const phone = clear ? (JSON.parse(clear) as { phone?: unknown }).phone : undefined
    if (typeof phone !== 'string') continue
    await remind(`b:${row.id}`, row.scheduled_start, phone, {
      bookingId: row.id,
      practitionerId: row.practitioner_user_id,
    })
  }

  const appointments = await client.query<{
    entity_id: string
    subject_id: string | null
    start_wall: string
    practitioner_id: string | null
  }>(
    `SELECT entity_id::text AS entity_id, subject_id, start_wall, practitioner_id
       FROM agenda_index
      WHERE site_id = $1 AND entity_type = 'Appointment' AND NOT deleted AND status = 'booked'
        AND start_wall > $2 AND start_wall <= $3`,
    [site.siteId, nowWall, until],
  )
  const contacts = await chartContacts(
    client,
    site.siteId,
    appointments.rows.flatMap((row) => row.subject_id ?? []),
  )
  for (const row of appointments.rows) {
    if (!row.subject_id) continue
    const { consents, phone } = contacts.of(row.subject_id)
    if (!consents || !phone) continue
    await remind(`a:${row.entity_id}`, row.start_wall, phone, {
      appointmentId: row.entity_id,
      ...(row.practitioner_id ? { practitionerId: row.practitioner_id } : {}),
    })
  }
  return planned
}
