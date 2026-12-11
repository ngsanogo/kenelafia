/**
 * A patient's manage link: see one appointment, cancel it, or move it.
 *
 * The link names an online booking. While no desk has attached it, the server changes the booking
 * row itself. Once it became a sealed appointment, the server cannot write that appointment: the
 * change waits in `patient_actions` until a workstation applies it, and meanwhile the old time is
 * free and a move's new time is held (`busyBetween`). What the patient sees comes from the booking
 * row and the agenda index — never from the chart.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  isUuidV4,
  mayChangeOnline,
  changeDeadline,
  bookingWindow,
  type Availability,
  type ManagedAppointment,
  type ManagedStatus,
  type PatientAction,
  type PatientActionRejection,
  type ProblemCode,
} from '@kenelafia/api-contract'
import { withTenant } from '../db/db.js'
import { decryptPayload } from '../crypto/payloadCrypto.js'
import { requirePayloadKeyring } from '../config.js'
import { emitIntegrationEvent } from '../integrations/service.js'
import { readBookingSetup, type BookingSetup } from './catalog.js'
import { optOutBooking } from '../sms/service.js'
import { bookingPhone, planMoveConfirmation, siteSmsOf } from '../sms/outbox.js'
import { smsConfig } from '../sms/gateway.js'
import {
  availabilityOf,
  bookingRules,
  earliestFree,
  holdFreeSlot,
  manageLinkExpiry,
  manageLinkHash,
  publicContactOf,
  publicSite,
  sendConfirmation,
  type BookingRules,
  type Fail,
  type SiteRow,
} from './service.js'

interface LinkRow {
  site_id: string
  booking_id: string
}

/** The booking a live manage link opens, or `null` — an unknown and an expired link look alike. */
async function openLink(pool: pg.Pool, token: string): Promise<LinkRow | null> {
  const { rows } = await pool.query<LinkRow>(
    `SELECT site_id, booking_id::text AS booking_id FROM manage_links
      WHERE token_hash = $1 AND expires_at > now()`,
    [manageLinkHash(token)],
  )
  return rows[0] ?? null
}

interface BookingRow {
  id: string
  practitioner_user_id: string
  scheduled_start: string
  scheduled_end: string
  status: 'booked' | 'claimed' | 'imported' | 'cancelled'
  confirmation_code: string
  motive_id: string | null
  appointment_id: string | null
  /** The patient asked to hear of an earlier free time. */
  earlier_wanted: boolean
}

/** The appointment as it stands now: the booking row, or the appointment the desk made of it. */
export interface Standing {
  booking: BookingRow
  start: string
  end: string
  practitionerId: string
  status: ManagedStatus
  /** The sealed appointment the desk holds, once the server has heard of it. */
  appointmentId?: string
  pending?: ManagedAppointment['pending']
}

const INDEX_STATUS: Record<string, ManagedStatus> = {
  booked: 'booked',
  'checked-in': 'booked',
  completed: 'attended',
  'no-show': 'missed',
  cancelled: 'cancelled',
}

export async function standing(
  client: pg.PoolClient,
  siteId: string,
  bookingId: string,
): Promise<Standing | null> {
  const { rows } = await client.query<BookingRow>(
    `SELECT id::text AS id, practitioner_user_id::text AS practitioner_user_id, scheduled_start,
            scheduled_end, status, confirmation_code, motive_id::text AS motive_id,
            appointment_id::text AS appointment_id, earlier_wanted_at IS NOT NULL AS earlier_wanted
       FROM online_bookings WHERE site_id = $1 AND id = $2`,
    [siteId, bookingId],
  )
  const booking = rows[0]
  if (!booking) return null
  const base = {
    booking,
    start: booking.scheduled_start,
    end: booking.scheduled_end,
    practitionerId: booking.practitioner_user_id,
  }
  if (booking.status === 'cancelled') return { ...base, status: 'cancelled' }
  if (booking.status !== 'imported') return { ...base, status: 'booked' }

  // The appointment the desk made of it, by the id it named or else by clinician and start.
  const index = await client.query<{
    entity_id: string
    practitioner_id: string | null
    start_wall: string
    end_wall: string
    status: string | null
    deleted: boolean
  }>(
    `SELECT entity_id::text AS entity_id, practitioner_id, start_wall, end_wall, status, deleted
       FROM agenda_index
      WHERE site_id = $1 AND entity_type = 'Appointment'
        AND (entity_id = $2::uuid
             OR ($2::uuid IS NULL AND practitioner_id = $3 AND start_wall = $4))
      LIMIT 1`,
    [siteId, booking.appointment_id, booking.practitioner_user_id, booking.scheduled_start],
  )
  // A change the patient asked for waits on the booking, whether or not the appointment it names
  // has reached the server yet: the desk may have attached the booking and not pushed since.
  const action = await client.query<{
    kind: 'cancel' | 'move'
    new_start: string | null
    new_end: string | null
  }>(
    `SELECT kind, new_start, new_end FROM patient_actions
      WHERE site_id = $1 AND booking_id = $2 AND status IN ('pending', 'claimed')`,
    [siteId, booking.id],
  )
  const open = action.rows[0]
  const pending = open
    ? {
        pending:
          open.kind === 'cancel'
            ? { kind: 'cancel' as const }
            : { kind: 'move' as const, start: open.new_start as string, end: open.new_end as string },
      }
    : {}
  const row = index.rows[0]
  if (!row)
    return {
      ...base,
      status: 'booked',
      ...(booking.appointment_id ? { appointmentId: booking.appointment_id } : {}),
      ...pending,
    }
  return {
    booking,
    start: row.start_wall,
    end: row.end_wall,
    practitionerId: row.practitioner_id ?? booking.practitioner_user_id,
    status: row.deleted ? 'cancelled' : (INDEX_STATUS[row.status ?? ''] ?? 'booked'),
    appointmentId: row.entity_id,
    ...pending,
  }
}

/** The motive's own words, read even when it is archived: the appointment still names it. */
async function motiveWords(
  client: pg.PoolClient,
  siteId: string,
  motiveId: string | null,
): Promise<{ label?: string; instructions?: string }> {
  if (!motiveId || !isUuidV4(motiveId)) return {}
  const { rows } = await client.query<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM entities
      WHERE site_id = $1 AND entity_type = 'VisitMotive' AND id = $2 AND deleted_at IS NULL`,
    [siteId, motiveId],
  )
  if (!rows[0]) return {}
  const payload = decryptPayload(requirePayloadKeyring(), siteId, rows[0].payload)
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const label = text(payload.label)
  const instructions = text(payload.instructions)
  return { ...(label ? { label } : {}), ...(instructions ? { instructions } : {}) }
}

async function clinicianName(client: pg.PoolClient, siteId: string, userId: string): Promise<string> {
  const { rows } = await client.query<{ name: string }>(
    `SELECT name FROM facility_users WHERE site_id = $1 AND user_id = $2`,
    [siteId, userId],
  )
  return rows[0]?.name ?? ''
}

async function viewOf(
  client: pg.PoolClient,
  site: SiteRow,
  rules: BookingRules | null,
  now: Standing,
): Promise<ManagedAppointment> {
  const words = await motiveWords(client, site.id, now.booking.motive_id)
  const accessInfo = rules?.policy.accessInfo
  const may =
    rules !== null &&
    mayChangeOnline({
      status: now.status,
      start: now.start,
      now: rules.now,
      cutoffHours: rules.policy.cancelCutoffHours,
      pending: now.pending !== undefined,
    })
  return {
    siteId: site.id,
    siteName: site.name,
    ...publicContactOf(site.config),
    ...(rules ? { timeZone: rules.timeZone } : {}),
    ...(accessInfo ? { accessInfo } : {}),
    start: now.start,
    end: now.end,
    clinicianId: now.practitionerId,
    clinicianName: await clinicianName(client, site.id, now.practitionerId),
    ...(now.booking.motive_id ? { motiveId: now.booking.motive_id } : {}),
    ...(words.label ? { motiveLabel: words.label } : {}),
    ...(words.instructions ? { instructions: words.instructions } : {}),
    confirmationCode: now.booking.confirmation_code,
    status: now.status,
    changeUntil: may && rules ? changeDeadline(now.start, rules.policy.cancelCutoffHours) : null,
    ...(now.pending ? { pending: now.pending } : {}),
    ...(may && offersEarlier(site) ? { earlier: { wanted: now.booking.earlier_wanted } } : {}),
  }
}

/** The facility texts earlier free times: it sends messages, through a gateway, with an offer text. */
function offersEarlier(site: SiteRow): boolean {
  return smsConfig().gateway !== null && Boolean(siteSmsOf(site)?.settings.offer)
}

interface Opened {
  link: LinkRow
  site: SiteRow
  /** `null` when the facility is not ready for online changes (no zone, unreadable policy). */
  rules: BookingRules | null
}

async function open(pool: pg.Pool, token: string): Promise<{ ok: true; opened: Opened } | Fail> {
  const link = await openLink(pool, token)
  if (!link) return { ok: false, code: 'manage.not_found' }
  const found = await publicSite(pool, link.site_id)
  if (!found.ok) return { ok: false, code: 'manage.not_found' }
  const rules = bookingRules(found.site)
  return { ok: true, opened: { link, site: found.site, rules: rules.ok ? rules : null } }
}

/** Why a change cannot be made online now, or `null` when it can. */
export function refusal(rules: BookingRules | null, now: Standing): ProblemCode | null {
  if (!rules || !rules.policy.enabled) return 'manage.too_late'
  if (now.pending) return 'manage.pending'
  // A desk is attaching the booking, or has and its appointment has not reached the server yet.
  if (now.booking.status === 'claimed') return 'manage.busy'
  if (now.booking.status === 'imported' && !now.appointmentId) return 'manage.busy'
  const may = mayChangeOnline({
    status: now.status,
    start: now.start,
    now: rules.now,
    cutoffHours: rules.policy.cancelCutoffHours,
    pending: false,
  })
  return may ? null : 'manage.too_late'
}

export async function managedView(
  pool: pg.Pool,
  token: string,
): Promise<{ ok: true; body: ManagedAppointment } | Fail> {
  const opened = await open(pool, token)
  if (!opened.ok) return opened
  const { link, site, rules } = opened.opened
  return withTenant(pool, site.id, async (client) => {
    const now = await standing(client, site.id, link.booking_id)
    if (!now) return { ok: false as const, code: 'manage.not_found' as const }
    return { ok: true as const, body: await viewOf(client, site, rules, now) }
  })
}

export async function manageCancel(
  pool: pg.Pool,
  token: string,
): Promise<{ ok: true; body: ManagedAppointment } | Fail> {
  const opened = await open(pool, token)
  if (!opened.ok) return opened
  const { link, site, rules } = opened.opened
  const result = await withTenant(pool, site.id, async (client) => {
    await client.query(`SELECT 1 FROM online_bookings WHERE site_id = $1 AND id = $2 FOR UPDATE`, [
      site.id,
      link.booking_id,
    ])
    const now = await standing(client, site.id, link.booking_id)
    if (!now) return { ok: false as const, code: 'manage.not_found' as const }
    const refused = refusal(rules, now)
    if (refused) return { ok: false as const, code: refused }
    if (now.booking.status === 'booked') {
      await client.query(
        `UPDATE online_bookings SET status = 'cancelled' WHERE site_id = $1 AND id = $2 AND status = 'booked'`,
        [site.id, link.booking_id],
      )
    } else {
      await client.query(
        `INSERT INTO patient_actions (id, site_id, booking_id, appointment_id, kind)
         VALUES ($1, $2, $3, $4, 'cancel')`,
        [randomUUID(), site.id, link.booking_id, now.appointmentId],
      )
    }
    const after = await standing(client, site.id, link.booking_id)
    return { ok: true as const, body: await viewOf(client, site, rules, after as Standing) }
  })
  if (result.ok)
    await emitIntegrationEvent(pool, site.id, 'booking.cancelled', { bookingId: link.booking_id })
  return result
}

/** The setup a move needs: the motive and the clinician the appointment already has. */
export async function moveChoice(
  client: pg.PoolClient,
  siteId: string,
  now: Standing,
  read?: BookingSetup,
) {
  const setup = read ?? (await readBookingSetup(client, siteId))
  const motive = setup.motives.find((m) => m.id === now.booking.motive_id)
  const agenda = setup.agendas.get(now.practitionerId)
  const clinician = setup.clinicians.find((c) => c.id === now.practitionerId)
  if (!motive || !agenda || !clinician) return null
  return { setup, motive, agenda, clinician }
}

export const ownTime = (now: Standing) => ({
  bookingId: now.booking.id,
  ...(now.appointmentId ? { appointmentId: now.appointmentId } : {}),
})

export async function manageAvailability(
  pool: pg.Pool,
  token: string,
  from: string,
  days: number,
): Promise<{ ok: true; body: Availability } | Fail> {
  const opened = await open(pool, token)
  if (!opened.ok) return opened
  const { link, site, rules } = opened.opened
  return withTenant(pool, site.id, async (client) => {
    const now = await standing(client, site.id, link.booking_id)
    if (!now) return { ok: false as const, code: 'manage.not_found' as const }
    const refused = refusal(rules, now)
    if (refused || !rules) return { ok: false as const, code: refused ?? 'manage.too_late' }
    const choice = await moveChoice(client, site.id, now)
    if (!choice) return { ok: false as const, code: 'booking.motive_not_found' as const }
    const body = await availabilityOf(client, site.id, {
      setup: choice.setup,
      choice: { motive: choice.motive, clinicians: [choice.clinician] },
      rules,
      from,
      days,
      own: ownTime(now),
    })
    return { ok: true as const, body }
  })
}

export async function manageMove(
  pool: pg.Pool,
  token: string,
  start: string,
): Promise<{ ok: true; body: ManagedAppointment } | Fail> {
  const opened = await open(pool, token)
  if (!opened.ok) return opened
  const { link, site, rules } = opened.opened
  const sms = siteSmsOf(site)
  /** The text that confirms the new time, when the server moved the booking itself. */
  let confirmationId: string | null = null
  const result = await withTenant(pool, site.id, async (client) => {
    const now = await standing(client, site.id, link.booking_id)
    if (!now) return { ok: false as const, code: 'manage.not_found' as const }
    const refused = refusal(rules, now)
    if (refused || !rules) return { ok: false as const, code: refused ?? 'manage.too_late' }
    const choice = await moveChoice(client, site.id, now)
    if (!choice) return { ok: false as const, code: 'booking.motive_not_found' as const }
    const window = bookingWindow(rules.policy, rules.now)
    const date = start.slice(0, 10)
    if (date > window.lastDate) return { ok: false as const, code: 'booking.unavailable' as const }
    const slot = await holdFreeSlot(client, site.id, {
      agenda: choice.agenda,
      motive: choice.motive,
      start,
      earliest: window.earliest,
      own: ownTime(now),
    })
    if (!slot) return { ok: false as const, code: 'booking.slot_taken' as const }
    // A move answers a request for an earlier time; the patient asks again if they want earlier still.
    await client.query(
      `UPDATE online_bookings SET earlier_wanted_at = NULL WHERE site_id = $1 AND id = $2`,
      [site.id, link.booking_id],
    )
    if (now.booking.status === 'booked') {
      await client.query(
        `UPDATE online_bookings SET scheduled_start = $3, scheduled_end = $4
          WHERE site_id = $1 AND id = $2 AND status = 'booked'`,
        [site.id, link.booking_id, slot.start, slot.end],
      )
      // The earlier texts named the old time. A move the desk applies is confirmed by the planner
      // once the moved appointment reaches the server (`planAppliedMoves`).
      const phone = sms ? await bookingPhone(client, site.id, link.booking_id) : null
      if (sms && phone && slot.start !== now.start) {
        confirmationId = await planMoveConfirmation(client, sms, {
          bookingId: link.booking_id,
          start: slot.start,
          practitionerId: now.practitionerId,
          phone,
        })
      }
    } else {
      await client.query(
        `INSERT INTO patient_actions
           (id, site_id, booking_id, appointment_id, kind, new_start, new_end, practitioner_id)
         VALUES ($1, $2, $3, $4, 'move', $5, $6, $7)`,
        [
          randomUUID(),
          site.id,
          link.booking_id,
          now.appointmentId,
          slot.start,
          slot.end,
          now.practitionerId,
        ],
      )
    }
    const after = await standing(client, site.id, link.booking_id)
    return { ok: true as const, body: await viewOf(client, site, rules, after as Standing) }
  })
  // The link keeps opening the appointment until a month after its new time.
  if (result.ok && rules) {
    const end = result.body.pending?.kind === 'move' ? result.body.pending.end : result.body.end
    await pool.query(
      `UPDATE manage_links SET expires_at = GREATEST(expires_at, $3)
        WHERE site_id = $1 AND booking_id = $2`,
      [site.id, link.booking_id, manageLinkExpiry(end, rules.timeZone)],
    )
  }
  if (result.ok) await sendConfirmation(pool, site, confirmationId)
  return result
}

/**
 * Ask, or stop asking, to hear of an earlier free time for this appointment. Only while
 * it may still move online, and only where the facility texts such offers.
 */
export async function manageEarlier(
  pool: pg.Pool,
  token: string,
  wanted: boolean,
): Promise<{ ok: true; body: ManagedAppointment } | Fail> {
  const opened = await open(pool, token)
  if (!opened.ok) return opened
  const { link, site, rules } = opened.opened
  return withTenant(pool, site.id, async (client) => {
    const now = await standing(client, site.id, link.booking_id)
    if (!now) return { ok: false as const, code: 'manage.not_found' as const }
    const refused = refusal(rules, now)
    if (refused) return { ok: false as const, code: refused }
    if (!offersEarlier(site) || !rules) return { ok: false as const, code: 'sms.unavailable' as const }
    // What is free earlier right now, the patient has just passed over: only a time earlier
    // still — one that frees up later — is worth a text.
    let known: string | null = null
    if (wanted) {
      const choice = await moveChoice(client, site.id, now)
      if (!choice) return { ok: false as const, code: 'booking.motive_not_found' as const }
      known = await earliestFree(client, site.id, {
        setup: choice.setup,
        rules,
        choices: [{ motive: choice.motive, clinicians: [choice.clinician] }],
        before: now.start,
        own: ownTime(now),
      })
    }
    await client.query(
      `UPDATE online_bookings
          SET earlier_wanted_at = CASE WHEN $3 THEN COALESCE(earlier_wanted_at, now()) END,
              earlier_offered_start = $4,
              earlier_offered_at = NULL
        WHERE site_id = $1 AND id = $2`,
      [site.id, link.booking_id, wanted, known],
    )
    const after = await standing(client, site.id, link.booking_id)
    return { ok: true as const, body: await viewOf(client, site, rules, after as Standing) }
  })
}

/** "No more messages" for the number of this booking, from its link. */
export async function manageSmsStop(pool: pg.Pool, token: string): Promise<{ ok: true } | Fail> {
  const opened = await open(pool, token)
  if (!opened.ok) return opened
  const { link, site } = opened.opened
  const callingCode = (site.config as { callingCode?: unknown } | null)?.callingCode
  await withTenant(pool, site.id, (client) =>
    optOutBooking(client, site.id, link.booking_id, callingCode),
  )
  return { ok: true }
}

// ── The desk's side ────────────────────────────────────────────────────────

/**
 * Changes waiting for a desk: pending ones, and this device's own unexpired claim. Another
 * device's live claim stays hidden; an expired one is listed again.
 */
export async function listPatientActions(
  pool: pg.Pool,
  siteId: string,
  deviceId: string,
): Promise<PatientAction[]> {
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{
      id: string
      appointment_id: string
      kind: 'cancel' | 'move'
      new_start: string | null
      new_end: string | null
      practitioner_id: string | null
      created_at: Date
    }>(
      `SELECT id::text AS id, appointment_id::text AS appointment_id, kind, new_start, new_end,
              practitioner_id::text AS practitioner_id, created_at
         FROM patient_actions
        WHERE site_id = $1
          AND (status = 'pending'
               OR (status = 'claimed' AND (claimed_until < now() OR claimed_by = $2)))
        ORDER BY created_at`,
      [siteId, deviceId],
    )
    return rows.map((row) => ({
      id: row.id,
      appointmentId: row.appointment_id,
      kind: row.kind,
      ...(row.kind === 'move'
        ? {
            start: row.new_start as string,
            end: row.new_end as string,
            practitionerId: row.practitioner_id as string,
          }
        : {}),
      requestedAt: row.created_at.toISOString(),
    }))
  })
}

/** One workstation takes the change, for two minutes, like an online booking. */
export async function claimPatientAction(
  pool: pg.Pool,
  siteId: string,
  actionId: string,
  deviceId: string,
): Promise<{ ok: true } | Fail> {
  const updated = await withTenant(pool, siteId, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE patient_actions
          SET status = 'claimed', claimed_by = $3, claimed_until = now() + interval '2 minutes'
        WHERE site_id = $1 AND id = $2
          AND (status = 'pending'
               OR (status = 'claimed' AND (claimed_until < now() OR claimed_by = $3)))`,
      [siteId, actionId, deviceId],
    )
    return rowCount ?? 0
  })
  return updated === 0 ? { ok: false, code: 'booking.unavailable' } : { ok: true }
}

/** The holder says how it went: applied to the appointment, or refused with the reason. */
export async function decidePatientAction(
  pool: pg.Pool,
  siteId: string,
  actionId: string,
  deviceId: string,
  outcome: { applied: true } | { rejected: PatientActionRejection },
): Promise<{ ok: true } | Fail> {
  const updated = await withTenant(pool, siteId, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE patient_actions
          SET status = $4, rejection = $5, decided_at = now(), claimed_until = NULL
        WHERE site_id = $1 AND id = $2 AND status = 'claimed' AND claimed_by = $3`,
      [
        siteId,
        actionId,
        deviceId,
        'applied' in outcome ? 'applied' : 'rejected',
        'rejected' in outcome ? outcome.rejected : null,
      ],
    )
    return rowCount ?? 0
  })
  return updated === 0 ? { ok: false, code: 'booking.unavailable' } : { ok: true }
}
