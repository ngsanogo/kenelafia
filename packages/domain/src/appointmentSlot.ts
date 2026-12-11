/**
 * Appointment SLOTS: the agenda's conflict finders (pure, no DB, no I/O).
 *
 * WHY a dedicated module: booking a slot needs a canonical datetime format, minute arithmetic and
 * an overlap rule. Those primitives — and the list of statuses that hold a slot — live in
 * `@kenelafia/api-contract` (`appointmentSlot.ts`), because the server's patient booking must answer
 * "is this practitioner busy?" exactly as the agenda does; import them from there. This module adds
 * what needs the `Appointment` entity: the practitioner, room and unavailability finders below.
 *
 * Datetime convention (SSOT in the contract): `scheduledStart` / `scheduledEnd` are LOCAL
 * WALL-CLOCK `YYYY-MM-DDTHH:mm:ss` with no zone; legacy UTC-instant rows are normalised.
 */

import {
  appointmentEnd,
  normalizeLocalDateTime,
  occupiesSlot,
  slotsOverlap,
} from '@kenelafia/api-contract'
import type { Appointment, PractitionerUnavailability } from './entities'

/** Durations offered at booking. Kept short on purpose: a longer list slows every booking down. */
export const APPOINTMENT_DURATION_CHOICES = [15, 30, 45, 60] as const

export interface SlotCandidate {
  practitionerId: string
  start: string
  end: string
  /** Bookable resource (room/box/equipment) for a room-clash check — see {@link findResourceConflicts}. */
  resourceId?: string
  /** Appointment being rescheduled — never conflicts with itself. */
  excludeAppointmentId?: string
}

/**
 * Appointments of the SAME practitioner that overlap the candidate slot, earliest first.
 *
 * Pure: the caller supplies the appointments to consider. Deliberately NOT blocking — overbooking
 * is a legitimate, everyday practice (patients arrive when they arrive). The software reports the
 * clash and the clinician decides: the posture records for practitioner and room clashes.
 * A declared unavailability is the one hard block ({@link findUnavailabilityConflicts}).
 */
export function findSlotConflicts(
  candidate: SlotCandidate,
  appointments: readonly Appointment[],
): Appointment[] {
  return appointments
    .filter((a) => a.id !== candidate.excludeAppointmentId)
    .filter((a) => a.practitionerId === candidate.practitionerId)
    .filter((a) => occupiesSlot(a.status))
    .filter((a) => slotsOverlap(candidate.start, candidate.end, a.scheduledStart, appointmentEnd(a)))
    .sort((a, b) =>
      normalizeLocalDateTime(a.scheduledStart) < normalizeLocalDateTime(b.scheduledStart) ? -1 : 1,
    )
}

/**
 * Appointments occupying the SAME resource (room/box/equipment) that overlap the candidate slot,
 * earliest first. Same half-open overlap and occupying-status rule as `findSlotConflicts` —
 * only the axis differs (resource instead of practitioner). Empty when the candidate books no
 * resource: "no room" is not a clash. Pure; the caller supplies the appointments. WARN, never block.
 */
export function findResourceConflicts(
  candidate: SlotCandidate,
  appointments: readonly Appointment[],
): Appointment[] {
  if (!candidate.resourceId) return []
  return appointments
    .filter((a) => a.id !== candidate.excludeAppointmentId)
    .filter((a) => a.resourceId === candidate.resourceId)
    .filter((a) => occupiesSlot(a.status))
    .filter((a) => slotsOverlap(candidate.start, candidate.end, a.scheduledStart, appointmentEnd(a)))
    .sort((a, b) =>
      normalizeLocalDateTime(a.scheduledStart) < normalizeLocalDateTime(b.scheduledStart) ? -1 : 1,
    )
}

/**
 * Unavailability windows of the SAME practitioner that overlap the candidate slot, earliest first.
 *
 * Pure; the caller supplies the ACTIVE windows to consider (soft-deleted ones already filtered out at
 * the Dexie query). Same half-open overlap as the two conflict finders above — but a non-empty result
 * is a HARD BLOCK, not a warning: over-booking a busy slot is legitimate daily practice, booking a
 * patient onto a practitioner's declared leave is not. Reads only cleartext clearKeys
 * (`practitionerId`/`start`/`end`), so the refusal needs no decryption (the `note` stays sealed).
 */
export function findUnavailabilityConflicts(
  practitionerId: string,
  start: string,
  end: string,
  windows: readonly PractitionerUnavailability[],
): PractitionerUnavailability[] {
  return windows
    .filter((w) => w.practitionerId === practitionerId)
    .filter((w) => slotsOverlap(start, end, w.start, w.end))
    .sort((a, b) => (normalizeLocalDateTime(a.start) < normalizeLocalDateTime(b.start) ? -1 : 1))
}
