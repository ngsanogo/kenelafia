/**
 * Free-slot computation: busy intervals, availability windows and slot holds.
 */
import type pg from 'pg'
import {
  AVAILABILITY_MAX_DAYS,
  DEFAULT_BOOKING_POLICY,
  addIsoDays,
  bookingWindow,
  cliniciansFor,
  computeOpenSlots,
  mergeOpenSlots,
  openingHoursOf,
  requestedDays,
  type Availability,
  type AvailabilityDay,
  type BusyInterval,
  type PublicBookingCatalog,
  type PublicClinician,
  type PublicMotive,
  type WeeklyRange,
} from '@kenelafia/api-contract'
import { withTenant } from '../../db/db.js'
import { agendaBusy } from '../../agenda/agendaIndex.js'
import { readBookingSetup, type BookingSetup } from '../catalog.js'
import {
  bookingRules,
  facilityCurrencyOf,
  publicContactOf,
  publicSite,
  type BookingRules,
  type Fail,
} from './site.js'

/** How far past the requested days the page's "next availability" looks, per read. */
const NEXT_AVAILABLE_CHUNK_DAYS = 14

interface BookingRow {
  practitioner_user_id: string
  scheduled_start: string
  scheduled_end: string
}

/** A booking or an appointment whose own time does not count: the one its patient is moving. */
interface OwnTime {
  bookingId?: string
  appointmentId?: string
}

/**
 * Times already taken between two wall clocks, per clinician: the agenda index —
 * appointments in a status that holds the slot, and declared unavailability such as leave — plus
 * online bookings a desk has not attached yet (`booked`, `claimed`), plus the new time of a move a
 * patient asked for and the desk has not applied. An `imported` booking holds its slot
 * only until the server holds the appointment it became; from then on that appointment decides, so
 * a slot the desk cancelled is offered again.
 */
async function busyBetween(
  client: pg.PoolClient,
  siteId: string,
  clinicianIds: readonly string[],
  fromWall: string,
  toWall: string,
  own: OwnTime = {},
): Promise<Map<string, BusyInterval[]>> {
  const busy = await agendaBusy(client, siteId, clinicianIds, fromWall, toWall, own.appointmentId)
  if (clinicianIds.length === 0) return busy
  const bookings = await client.query<BookingRow>(
    `SELECT b.practitioner_user_id::text AS practitioner_user_id, b.scheduled_start, b.scheduled_end
       FROM online_bookings b
      WHERE b.site_id = $1
        AND b.practitioner_user_id = ANY($2::uuid[])
        AND b.scheduled_start < $4
        AND b.scheduled_end > $3
        AND b.id IS DISTINCT FROM $5::uuid
        AND (
          b.status IN ('booked', 'claimed')
          OR (
            b.status = 'imported'
            AND NOT EXISTS (
              SELECT 1 FROM agenda_index a
               WHERE a.site_id = b.site_id
                 AND a.entity_type = 'Appointment'
                 AND (
                   a.entity_id = b.appointment_id
                   OR (b.appointment_id IS NULL
                       AND a.practitioner_id = b.practitioner_user_id::text
                       AND a.start_wall = b.scheduled_start)
                 )
            )
          )
        )`,
    [siteId, [...clinicianIds], fromWall, toWall, own.bookingId ?? null],
  )
  for (const row of bookings.rows) {
    busy.get(row.practitioner_user_id)?.push({ start: row.scheduled_start, end: row.scheduled_end })
  }
  const moves = await client.query<{ practitioner_id: string; new_start: string; new_end: string }>(
    `SELECT practitioner_id::text AS practitioner_id, new_start, new_end
       FROM patient_actions
      WHERE site_id = $1
        AND kind = 'move'
        AND status IN ('pending', 'claimed')
        AND practitioner_id = ANY($2::uuid[])
        AND new_start < $4
        AND new_end > $3`,
    [siteId, [...clinicianIds], fromWall, toWall],
  )
  for (const row of moves.rows) {
    busy.get(row.practitioner_id)?.push({ start: row.new_start, end: row.new_end })
  }
  return busy
}

interface BookingChoice {
  motive: PublicMotive
  clinicians: PublicClinician[]
}

/**
 * The motive and the clinicians a request may book: the motive must be open to this patient, and a
 * named clinician must be one who takes it — and who takes new patients, for a new patient.
 */
export function choiceOf(
  setup: BookingSetup,
  motiveId: string,
  clinicianId: string | undefined,
  returning: boolean,
): { ok: true; choice: BookingChoice } | Fail {
  const motive = setup.motives.find((m) => m.id === motiveId)
  if (!motive || (motive.audience === 'returning' && !returning)) {
    return { ok: false, code: 'booking.motive_not_found' }
  }
  let clinicians = cliniciansFor(setup, motive, returning)
  if (clinicianId !== undefined) {
    clinicians = clinicians.filter((c) => c.id === clinicianId)
    if (clinicians.length === 0) return { ok: false, code: 'booking.practitioner_not_found' }
  }
  return { ok: true, choice: { motive, clinicians } }
}

export interface AvailabilityQuery {
  motiveId: string
  clinicianId?: string
  from: string
  days: number
  returning: boolean
}

/**
 * The free times for a choice over up to a week from `from`, and, when those days have none, the
 * first later day that does — so the page can say "next availability on …" instead of an empty week.
 */
export async function availabilityOf(
  client: pg.PoolClient,
  siteId: string,
  input: {
    setup: BookingSetup
    choice: BookingChoice
    rules: BookingRules
    from: string
    days: number
    own?: OwnTime
  },
): Promise<Availability> {
  const window = bookingWindow(input.rules.policy, input.rules.now)
  const ids = input.choice.clinicians.map((c) => c.id)
  const read = async (dates: string[]): Promise<AvailabilityDay[]> => {
    if (dates.length === 0) return []
    const busy = await busyBetween(
      client,
      siteId,
      ids,
      `${dates[0]}T00:00:00`,
      `${addIsoDays(dates[dates.length - 1], 1)}T00:00:00`,
      input.own,
    )
    return mergeOpenSlots({
      dates,
      agendas: input.choice.clinicians.flatMap((c) => input.setup.agendas.get(c.id) ?? []),
      motive: input.choice.motive,
      busyOf: (id) => busy.get(id) ?? [],
      earliest: window.earliest,
    })
  }

  const days = Math.min(Math.max(input.days, 1), AVAILABILITY_MAX_DAYS)
  const dates = requestedDays(input.from, days, window)
  const requested = await read(dates)
  let nextAvailable: string | null = null
  if (dates.length > 0 && requested.every((d) => d.slots.length === 0)) {
    let from = addIsoDays(dates[dates.length - 1], 1)
    while (nextAvailable === null && from <= window.lastDate) {
      const chunk = requestedDays(from, NEXT_AVAILABLE_CHUNK_DAYS, window)
      nextAvailable = (await read(chunk)).find((d) => d.slots.length > 0)?.date ?? null
      from = addIsoDays(from, NEXT_AVAILABLE_CHUNK_DAYS)
    }
  }
  return { today: window.today, lastDate: window.lastDate, days: requested, nextAvailable }
}

/**
 * The earliest free start among `choices`, inside the booking window and before `before` when given,
 * on the facility's clock — reading the window a fortnight at a time and stopping at the first day
 * anything is free. `own` is the visit being moved, whose time does not count as taken.
 */
export async function earliestFree(
  client: pg.PoolClient,
  siteId: string,
  input: {
    setup: BookingSetup
    rules: BookingRules
    choices: readonly BookingChoice[]
    before?: string
    own?: OwnTime
  },
): Promise<string | null> {
  const choices = input.choices.filter((choice) => choice.clinicians.length > 0)
  if (choices.length === 0) return null
  const ids = [...new Set(choices.flatMap((choice) => choice.clinicians.map((c) => c.id)))]
  const window = bookingWindow(input.rules.policy, input.rules.now)
  const lastDate =
    input.before && input.before.slice(0, 10) < window.lastDate
      ? input.before.slice(0, 10)
      : window.lastDate
  let from = window.today
  while (from <= lastDate) {
    const dates = requestedDays(from, NEXT_AVAILABLE_CHUNK_DAYS, { today: window.today, lastDate })
    const last = dates[dates.length - 1]
    if (!last) return null
    const busy = await busyBetween(
      client,
      siteId,
      ids,
      `${dates[0]}T00:00:00`,
      `${addIsoDays(last, 1)}T00:00:00`,
      input.own,
    )
    let best: string | null = null
    for (const choice of choices) {
      const days = mergeOpenSlots({
        dates,
        agendas: choice.clinicians.flatMap((c) => input.setup.agendas.get(c.id) ?? []),
        motive: choice.motive,
        busyOf: (id) => busy.get(id) ?? [],
        earliest: window.earliest,
      })
      const start = days.find((day) => day.slots.length > 0)?.slots[0]?.start
      if (start && (best === null || start < best)) best = start
    }
    if (best) return input.before === undefined || best < input.before ? best : null
    from = addIsoDays(last, 1)
  }
  return null
}

/**
 * The first time a new patient may book here, whatever the motive and the clinician — what the
 * public page and the directory show as "next availability".
 */
export function firstOpening(
  client: pg.PoolClient,
  siteId: string,
  setup: BookingSetup,
  rules: BookingRules,
): Promise<string | null> {
  const choices = setup.motives
    .filter((motive) => motive.audience === 'public')
    .map((motive) => ({ motive, clinicians: cliniciansFor(setup, motive, false) }))
  return earliestFree(client, siteId, { setup, rules, choices })
}

export async function publicAvailability(
  pool: pg.Pool,
  siteId: string,
  query: AvailabilityQuery,
): Promise<{ ok: true; body: Availability } | Fail> {
  const found = await publicSite(pool, siteId)
  if (!found.ok) return found
  const { site } = found
  const rules = bookingRules(site)
  if (!rules.ok) return rules
  if (!rules.policy.enabled) return { ok: false, code: 'booking.closed' }

  return withTenant(pool, site.id, async (client) => {
    const setup = await readBookingSetup(client, site.id)
    const chosen = choiceOf(setup, query.motiveId, query.clinicianId, query.returning)
    if (!chosen.ok) return chosen
    const body = await availabilityOf(client, site.id, {
      setup,
      choice: chosen.choice,
      rules,
      from: query.from,
      days: query.days,
    })
    return { ok: true as const, body }
  })
}

/**
 * The time starting at `start` if this clinician still has it free for the motive, with their
 * agenda held for the rest of the transaction. Two bookings for the same clinician then decide one
 * after the other, whatever their durations — the unique index on the start alone cannot see two
 * overlapping visits that start at different times.
 */
export async function holdFreeSlot(
  client: pg.PoolClient,
  siteId: string,
  input: {
    agenda: { clinicianId: string; weekly: readonly WeeklyRange[]; stepMinutes: number }
    motive: Pick<PublicMotive, 'id' | 'durationMinutes'>
    start: string
    earliest: string
    own?: OwnTime
  },
): Promise<{ start: string; end: string } | undefined> {
  const { agenda } = input
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `online-booking:${siteId}:${agenda.clinicianId}`,
  ])
  const date = input.start.slice(0, 10)
  const busy = await busyBetween(
    client,
    siteId,
    [agenda.clinicianId],
    `${date}T00:00:00`,
    `${addIsoDays(date, 1)}T00:00:00`,
    input.own,
  )
  return computeOpenSlots({
    date,
    weekly: agenda.weekly,
    stepMinutes: agenda.stepMinutes,
    motiveId: input.motive.id,
    durationMinutes: input.motive.durationMinutes,
    busy: busy.get(agenda.clinicianId) ?? [],
    earliest: input.earliest,
  }).find((s) => s.start === input.start)
}

export async function publicCatalog(
  pool: pg.Pool,
  siteId: string,
): Promise<{ ok: true; body: PublicBookingCatalog } | Fail> {
  const found = await publicSite(pool, siteId)
  if (!found.ok) return found
  const { site } = found
  const rules = bookingRules(site)
  const policy = rules.ok ? rules.policy : DEFAULT_BOOKING_POLICY
  // A facility that is not ready shows itself and says to call, like one that closed booking.
  const bookingEnabled = rules.ok && policy.enabled
  const { setup, opening } = await withTenant(pool, site.id, async (client) => {
    const setup = await readBookingSetup(client, site.id)
    const opening = rules.ok && bookingEnabled ? await firstOpening(client, site.id, setup, rules) : null
    return { setup, opening }
  })
  return {
    ok: true,
    body: {
      siteId: site.id,
      siteName: site.name,
      ...publicContactOf(site.config),
      ...(rules.ok ? { timeZone: rules.timeZone } : {}),
      currency: facilityCurrencyOf(site.config),
      bookingEnabled,
      ...(policy.accessInfo ? { accessInfo: policy.accessInfo } : {}),
      ...(policy.presentation ? { presentation: policy.presentation } : {}),
      paymentMethods: policy.paymentMethods,
      languages: policy.languages,
      cancelCutoffHours: policy.cancelCutoffHours,
      motives: setup.motives,
      clinicians: setup.clinicians,
      openingHours: openingHoursOf([...setup.agendas.values()].map((agenda) => agenda.weekly)),
      firstOpening: opening,
    },
  }
}
