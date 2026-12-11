/**
 * Patient cancel/move rules from a manage link. Sealed appointments become a desk `PatientAction`;
 * unattached bookings the server changes itself. Pure: wall clocks, "now" passed in.
 */

import { addMinutes } from './appointmentSlot.js'

/** The secret in a manage link (`/r/<token>`): 16 random bytes, base64url, 22 characters. */
const MANAGE_TOKEN = /^[A-Za-z0-9_-]{22}$/

export function isManageToken(value: unknown): value is string {
  return typeof value === 'string' && MANAGE_TOKEN.test(value)
}

export type PatientActionKind = 'cancel' | 'move'

/** Where a patient's change stands, as the desk sees it. */
export type PatientActionStatus = 'pending' | 'claimed' | 'applied' | 'rejected'

/** Where an appointment stands, as its patient sees it. */
export type ManagedStatus = 'booked' | 'cancelled' | 'attended' | 'missed'

/** One appointment, as its manage link shows it: never a chart, only this visit. */
export interface ManagedAppointment {
  siteId: string
  siteName: string
  phone?: string
  address?: string
  city?: string
  /** The facility's published point, for directions. */
  latitude?: number
  longitude?: number
  /** The facility's IANA zone, for the calendar file. */
  timeZone?: string
  accessInfo?: string
  start: string
  end: string
  clinicianId: string
  clinicianName: string
  motiveId?: string
  motiveLabel?: string
  instructions?: string
  confirmationCode: string
  status: ManagedStatus
  /** The last moment a cancel or a move is accepted online, or `null` when it has passed. */
  changeUntil: string | null
  /** A change the patient asked for and the desk has not applied yet. */
  pending?: { kind: 'cancel' } | { kind: 'move'; start: string; end: string }
  /**
   * Present when the facility can text an earlier free time and the appointment may
   * still move: whether the patient asked to hear of one.
   */
  earlier?: { wanted: boolean }
}

/** A change the desk applies to an appointment it holds. */
export interface PatientAction {
  id: string
  appointmentId: string
  kind: PatientActionKind
  /** For a move: the new time, and the clinician (the same one, the patient cannot change it). */
  start?: string
  end?: string
  practitionerId?: string
  requestedAt: string
}

/** Why the desk could not apply a change — the patient is told to call. */
export type PatientActionRejection = 'not_found' | 'not_booked' | 'unavailable'

/** The last wall-clock moment a patient may still change an appointment starting at `start`. */
export function changeDeadline(start: string, cutoffHours: number): string {
  return addMinutes(start, -cutoffHours * 60)
}

/**
 * Whether the patient may still cancel or move: the appointment is booked, nothing is pending, and
 * the facility's cutoff has not passed.
 */
export function mayChangeOnline(input: {
  status: ManagedStatus
  start: string
  now: string
  cutoffHours: number
  pending: boolean
}): boolean {
  if (input.status !== 'booked' || input.pending) return false
  return input.now < changeDeadline(input.start, input.cutoffHours)
}
