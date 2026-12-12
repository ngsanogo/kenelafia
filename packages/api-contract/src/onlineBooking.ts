/**
 * Patient self-booking: what the public page reads and sends (motives, the
 * funnel).
 *
 * The page shows the facility, the visit motives patients may book, the clinicians who take them,
 * and their free times; the patient picks one and leaves a name and a phone number. It never reads
 * a chart. The server enforces every rule here, so a time the page offers is a time it accepts.
 *
 * Pure: no database, no clock read. Wall-clock strings are `YYYY-MM-DDTHH:mm:ss` with NO zone, on
 * the facility's own clock (`wallClock.ts`).
 */

import { addMinutes } from './appointmentSlot.js'
import { isIsoDate } from './bookingSlots.js'
import type { AcceptedPaymentMethod, BookingPolicy } from './bookingPolicy.js'
import type { OpeningDay } from './directory.js'
import { isUuidV4 } from './validation.js'

// ── What the page reads ────────────────────────────────────────────────────

/** A motive as the public page offers it. `staff` motives never leave the facility. */
export interface PublicMotive {
  id: string
  label: string
  durationMinutes: number
  /** `returning`: only for patients the facility already knows. */
  audience: 'public' | 'returning'
  /** The catalog's clinicians who take it, in the catalog's order. */
  clinicianIds: string[]
  /** What the patient reads before confirming: what to bring, how to prepare. */
  instructions?: string
  /** The price of the tariff the motive names, in smallest units of the catalog's `currency`. */
  priceXof?: number
}

export interface PublicClinician {
  id: string
  name: string
  /** A code of `specialties.ts`. */
  specialty?: string
  /** ISO 639 codes. */
  languages: string[]
  presentation?: string
  /** A patient the facility does not know yet may book them. */
  acceptsNewPatients: boolean
}

export interface PublicBookingCatalog {
  siteId: string
  siteName: string
  /** Facility contact from `sites.config`: the controller the privacy notice names. */
  phone?: string
  address?: string
  city?: string
  /** WGS84 decimal degrees when both are published. */
  latitude?: number
  longitude?: number
  /**
   * The facility's IANA zone, when it has one: the wall-clock times it publishes are on
   * it, and a calendar file needs it to name the real instant.
   */
  timeZone?: string
  /** The currency of the prices (ISO 4217). Absent: XOF. */
  currency?: string
  /** Off, the page shows the facility and says to call: the policy closed online booking. */
  bookingEnabled: boolean
  accessInfo?: string
  presentation?: string
  paymentMethods: AcceptedPaymentMethod[]
  languages: string[]
  /** A patient may cancel online until this many hours before the time. */
  cancelCutoffHours: number
  /** Motives with at least one clinician, in the facility's order. */
  motives: PublicMotive[]
  /** Clinicians open to online booking who take at least one motive, by name. */
  clinicians: PublicClinician[]
  /** When those clinicians receive, per weekday. */
  openingHours: OpeningDay[]
  /**
   * The first time a new patient may book, on the facility's clock; `null` when booking is closed
   * or nothing is free within the horizon.
   */
  firstOpening: string | null
}

/** The most days one availability request returns: a week, the page's strip. */
export const AVAILABILITY_MAX_DAYS = 7

export interface AvailableSlot {
  start: string
  end: string
  /** Who is free then, in the catalog's order; the first is who "first available" books. */
  clinicianIds: string[]
}

export interface AvailabilityDay {
  date: string
  slots: AvailableSlot[]
}

export interface Availability {
  /** The facility's today: the page draws its calendar on the facility's clock. */
  today: string
  /** The last day a patient may book. */
  lastDate: string
  days: AvailabilityDay[]
  /** When the requested days hold no free time: the first later day that does, else `null`. */
  nextAvailable: string | null
}

// ── What the page sends ───────────────────────────────────────────────────

export type BookingGender = 'female' | 'male' | 'unknown'

/**
 * Who the visit is for. Names and a phone number are required; the rest the desk can complete
 * on the day.
 */
export interface BookingIdentity {
  family: string
  given: string
  phone: string
  birthDate?: string
  gender?: BookingGender
  /** The patient's own words about why they come. */
  reason?: string
  /**
   * Who booked, when the visit is for someone else — a child, a parent. The names and
   * the birth date above are the patient's; the phone is the booker's, who receives the messages.
   */
  bookedBy?: { family: string; given: string }
}

export interface BookingRequest {
  motiveId: string
  /** Absent: the first clinician free at that time. */
  clinicianId?: string
  start: string
  /** The patient says the facility already knows them. */
  returning: boolean
  /** The patient asks for text-message reminders. */
  smsReminders: boolean
  identity: BookingIdentity
  /**
   * Signed in to the account: which of its people the visit is for, so the account
   * lists it under that name. Refused without the account session that owns it.
   */
  profileId?: string
}

export interface AcceptedBooking {
  /** Eight characters the desk reads back; it also cancels the booking. */
  confirmationCode: string
  start: string
  end: string
  clinicianName: string
  motiveLabel: string
  instructions?: string
  /** The secret of the patient's manage link, `/r/<token>`. Shown once, never stored. */
  manageToken: string
}

/**
 * A booking as the desk receives it, under the person session, to attach to a chart.
 * The identity is the patient's own declaration, not a verified one.
 */
export interface StaffBooking {
  id: string
  practitionerId: string
  /** Absent on a booking made before motives. */
  motiveId?: string
  start: string
  end: string
  confirmationCode: string
  returning: boolean
  smsReminders: boolean
  identity: BookingIdentity
}

/**
 * Optional body of `POST /facility/online-bookings/:id/import`. `appointmentId` names the
 * appointment the desk created from the booking: from then on that appointment's status and time
 * decide whether the slot is taken, so a cancellation frees it. A workstation that omits it is still
 * understood — the server then recognises the appointment by its `online:<code>` notes marker or by
 * the same practitioner and start.
 */
export interface OnlineBookingImportRequest {
  appointmentId?: string
}

/** Bookings one phone number may hold before the desk has attached any of them. */
export const PENDING_BOOKINGS_PER_PHONE = 3

// ── Rules ──────────────────────────────────────────────────────────────────

/** A busy time as the agenda index returns it, half-open, wall clock. */
export interface BusyInterval {
  start: string
  end: string
}

const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/

export function isWallClock(value: unknown): value is string {
  return typeof value === 'string' && WALL.test(value) && isIsoDate(value.slice(0, 10))
}

export function addIsoDays(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}

/** The days a patient may book from `now` under `policy`: today through the horizon, and from when. */
export function bookingWindow(
  policy: Pick<BookingPolicy, 'horizonDays' | 'minLeadMinutes'>,
  now: string,
): { today: string; lastDate: string; earliest: string } {
  const today = now.slice(0, 10)
  return {
    today,
    lastDate: addIsoDays(today, policy.horizonDays - 1),
    earliest: addMinutes(now, policy.minLeadMinutes),
  }
}

/**
 * The days `[from, from + days)` clipped to the booking window, in order. Empty when `from` is
 * outside it.
 */
export function requestedDays(
  from: string,
  days: number,
  window: { today: string; lastDate: string },
): string[] {
  const out: string[] = []
  const first = from < window.today ? window.today : from
  for (let i = 0; i < days; i++) {
    const date = addIsoDays(first, i)
    if (date > window.lastDate) break
    out.push(date)
  }
  return out
}

/**
 * The same phone number however it was typed: digits only, the facility's calling code and the
 * national trunk zeros dropped. `+223 07 00 00 00`, `0022307000000` and `07 00 00 00` give one key
 * at a `+223` facility; a number with another country's code keeps it. Used to count the bookings
 * one number holds, never to dial.
 */
export function phoneKey(phone: string, callingCode?: string): string {
  const trimmed = phone.trim()
  let digits = trimmed.replace(/\D/g, '')
  const international = trimmed.startsWith('+') || digits.startsWith('00')
  if (digits.startsWith('00')) digits = digits.slice(2)
  const code = callingCode?.replace(/\D/g, '') ?? ''
  if (international) {
    if (!code || !digits.startsWith(code)) return `+${digits}`
    digits = digits.slice(code.length)
  }
  return digits.replace(/^0+/, '')
}

const NAME = /^[\p{L}\p{M}][\p{L}\p{M} '’-]{0,79}$/u
const PHONE = /^[+0-9][0-9 .()-]{5,19}$/

/** A family or given name as the public form takes it: letters (any script), spaces, ' and -. */
export function isPersonName(value: string): boolean {
  return NAME.test(value)
}

/** A short dial string, not a verified number. */
export function isDialString(value: string): boolean {
  return PHONE.test(value)
}
const REASON_MAX = 200

export type BookingIdentityError =
  'family' | 'given' | 'phone' | 'birthDate' | 'gender' | 'reason' | 'bookedBy'

/**
 * The identity typed on the public form. Names are letters (any script), spaces, apostrophes and
 * hyphens. The phone is a short dial string, not a verified number. An empty optional field is
 * absent.
 */
export function parseBookingIdentity(
  raw: unknown,
): { ok: true; value: BookingIdentity } | { ok: false; field: BookingIdentityError } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'family' }
  const body = raw as Record<string, unknown>
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const family = text(body.family)
  const given = text(body.given)
  const phone = text(body.phone)
  const birthDate = text(body.birthDate)
  const reason = text(body.reason)
  const gender = body.gender

  // An optional answer given with the wrong type is an error, not an answer left out.
  const mistyped = (value: unknown) => value !== undefined && typeof value !== 'string'

  if (!isPersonName(family)) return { ok: false, field: 'family' }
  if (!isPersonName(given)) return { ok: false, field: 'given' }
  if (!isDialString(phone)) return { ok: false, field: 'phone' }
  if (mistyped(body.birthDate) || (birthDate && !isIsoDate(birthDate))) {
    return { ok: false, field: 'birthDate' }
  }
  if (gender !== undefined && gender !== 'female' && gender !== 'male' && gender !== 'unknown') {
    return { ok: false, field: 'gender' }
  }
  if (mistyped(body.reason) || reason.length > REASON_MAX) return { ok: false, field: 'reason' }

  let bookedBy: BookingIdentity['bookedBy']
  if (body.bookedBy !== undefined) {
    const by = body.bookedBy
    if (!by || typeof by !== 'object' || Array.isArray(by)) return { ok: false, field: 'bookedBy' }
    const byFamily = text((by as Record<string, unknown>).family)
    const byGiven = text((by as Record<string, unknown>).given)
    if (!isPersonName(byFamily) || !isPersonName(byGiven)) return { ok: false, field: 'bookedBy' }
    // A relative's chart is found by the birth date as much as by the names: a child's is
    // otherwise one more child of the same family.
    if (!birthDate) return { ok: false, field: 'birthDate' }
    bookedBy = { family: byFamily, given: byGiven }
  }

  return {
    ok: true,
    value: {
      family,
      given,
      phone,
      ...(birthDate ? { birthDate } : {}),
      ...(gender ? { gender } : {}),
      ...(reason ? { reason } : {}),
      ...(bookedBy ? { bookedBy } : {}),
    },
  }
}

export type BookingRequestError =
  | 'motiveId'
  | 'clinicianId'
  | 'start'
  | 'returning'
  | 'smsReminders'
  | 'profileId'
  | BookingIdentityError

/** Strict read of a booking request body; the first field at fault otherwise. */
export function parseBookingRequest(
  raw: unknown,
): { ok: true; value: BookingRequest } | { ok: false; field: BookingRequestError } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'motiveId' }
  const body = raw as Record<string, unknown>
  if (typeof body.motiveId !== 'string' || !isUuidV4(body.motiveId)) {
    return { ok: false, field: 'motiveId' }
  }
  if (
    body.clinicianId !== undefined &&
    (typeof body.clinicianId !== 'string' || !isUuidV4(body.clinicianId))
  ) {
    return { ok: false, field: 'clinicianId' }
  }
  if (!isWallClock(body.start)) return { ok: false, field: 'start' }
  if (typeof body.returning !== 'boolean') return { ok: false, field: 'returning' }
  if (typeof body.smsReminders !== 'boolean') return { ok: false, field: 'smsReminders' }
  const identity = parseBookingIdentity(body.identity)
  if (!identity.ok) return identity
  if (
    body.profileId !== undefined &&
    (typeof body.profileId !== 'string' || !isUuidV4(body.profileId))
  ) {
    return { ok: false, field: 'profileId' }
  }
  return {
    ok: true,
    value: {
      motiveId: body.motiveId,
      ...(typeof body.clinicianId === 'string' ? { clinicianId: body.clinicianId } : {}),
      start: body.start,
      returning: body.returning,
      smsReminders: body.smsReminders,
      identity: identity.value,
      ...(typeof body.profileId === 'string' ? { profileId: body.profileId } : {}),
    },
  }
}

/**
 * The motives a patient may book: every `public` one, and the `returning` ones when they say the
 * facility knows them.
 */
export function motivesFor(motives: readonly PublicMotive[], returning: boolean): PublicMotive[] {
  return motives.filter((m) => m.audience === 'public' || returning)
}

/**
 * The clinicians a patient may book for a motive: those who take it, and, for a patient new to the
 * facility, only those who accept new patients.
 */
export function cliniciansFor(
  catalog: Pick<PublicBookingCatalog, 'clinicians'>,
  motive: Pick<PublicMotive, 'clinicianIds'>,
  returning: boolean,
): PublicClinician[] {
  const taking = new Set(motive.clinicianIds)
  return catalog.clinicians.filter((c) => taking.has(c.id) && (returning || c.acceptsNewPatients))
}
