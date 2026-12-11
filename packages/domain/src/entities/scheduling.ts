import type { SyncMeta } from '../syncMeta'
import type { RecurrenceRule } from '../appointmentRecurrence'
import type { WeeklyRange } from '@kenelafia/api-contract'

export type AppointmentStatus = 'booked' | 'checked-in' | 'completed' | 'cancelled' | 'no-show'

export type AppointmentOrigin = 'desk' | 'online' | 'account'

/** Scheduled appointment — calendar (offline-first). */
export interface Appointment extends SyncMeta {
  kind: 'Appointment'
  patientId: string
  practitionerId?: string
  /** Program / specialty (`cpn`, `vitals`, `general-medicine`, …). */
  programId: string
  scheduledStart: string
  scheduledEnd?: string
  status: AppointmentStatus
  /**
   * Visit NATURE — a catalog id from `domain/appointmentType.ts` (consultation, follow-up,
   * procedure…), orthogonal to `programId` (the clinical pathway). Drives the pre-filled default
   * duration at booking; sealed at rest, absent on legacy appointments. The display label is
   * resolved web-side (`apps/web/src/ui/appointment/appointmentLabels.ts`).
   */
  appointmentType?: string
  /**
   * The facility motive booked (`VisitMotive.id`): what the visit is for, its duration and
   * who may book it. Absent on appointments booked before motives; `resolveMotive` then falls back
   * to the motive that replaced their `appointmentType`.
   */
  motiveId?: string
  /** How the appointment was made: at the desk, on the public page, from the patient's account. */
  origin?: AppointmentOrigin
  reason?: string
  notes?: string
  /**
   * Bookable RESOURCE occupied by the slot — a room, box or shared equipment. Free text.
   * Drives room-conflict detection at the same level as the practitioner
   * clash; sealed at rest, read hydrated for the conflict check.
   */
  resourceId?: string
  /**
   * Recurring series this occurrence belongs to — a shared UUID across every occurrence of one
   * series. The series is MATERIALIZED: each occurrence is a real appointment, so conflict detection,
   * sync and per-occurrence edits/cancels all work unchanged; the id only makes "cancel the whole
   * series" possible. A one-off appointment has none. Sealed at rest; a series is scoped to ONE
   * patient, so occurrences are found through the patient's `[del+patientId]` index (no new index).
   */
  seriesId?: string
  /** Recurrence rule that generated the series (snapshot on each occurrence, for display). */
  recurrence?: RecurrenceRule
  /**
   * Why the appointment was cancelled — captured at cancellation, distinct from `reason` (the
   * booking motive). Absent until cancelled. Without it a cancelled slot cannot say why, which is
   * exactly what an absenteeism analysis needs. Sealed at rest (free text, potential PHI).
   */
  cancelReason?: string
  /**
   * When the patient ARRIVED (check-in instant) — what the waiting-room display orders and
   * measures wait time by. Distinct from `scheduledStart` (the plan) and from `updatedAt` (moved by
   * any later edit). Absent until checked in, and absent on rows checked in before this field
   * existed — readers fall back to `scheduledStart`. Sealed at rest like `scheduledEnd`.
   */
  checkedInAt?: string
  /** Linked encounter once visit started. */
  encounterId?: string
}

/** Why a practitioner is not bookable during a window. */
export type UnavailabilityReason = 'leave' | 'on-call' | 'training' | 'other'

/**
 * A window during which a practitioner is NOT bookable — leave, on-call, training. Booking an
 * appointment whose slot overlaps a practitioner's unavailability is REFUSED (a hard block at the write
 * path), UNLIKE a slot/room clash which is only a warning: over-booking is legitimate practice, but a
 * declared unavailability is not. It replicates like the appointment itself, so the refusal holds on any
 * station that has seen the unavailability (the offline pre-sync window is the same one every
 * cross-station invariant has). MUTABLE (a leave can be shortened or cancelled), per-field
 * LWW like the rest — NOT append-only. `practitionerId`/`start`/`end`/`reason` stay cleartext so the
 * overlap check reads them without a key; only `note` is sealed.
 */
export interface PractitionerUnavailability extends SyncMeta {
  kind: 'PractitionerUnavailability'
  /** The practitioner (a `User.id`) who is unavailable. */
  practitionerId: string
  /** Local wall-clock window `[start, end)`, same format as `Appointment.scheduledStart` (no zone). */
  start: string
  end: string
  reason?: UnavailabilityReason
  /** Optional free-text note (SEALED — may carry a personal reason). */
  note?: string
}

/**
 * Lifecycle of a waiting-list entry: `waiting` while the patient wants a slot, `booked` once
 * an appointment satisfied it (the entry keeps `bookedAppointmentId` as its trace). A patient who no
 * longer wants the slot is a SOFT DELETE, not a status — the list is `del=0 ∧ status='waiting'`.
 */
export type WaitlistStatus = 'waiting' | 'booked'

/**
 * A patient waiting for an appointment slot — the "liste d'attente" behind
 * rescheduling-on-cancellation: when a booked slot frees up, the entries matching its practitioner
 * are proposed to fill it, first asked first (FIFO by `createdAt`).
 *
 * Synced like the `Appointment` it eventually becomes: two workstations must not both promise the
 * same freed slot, and the front desk registers requests from any station. MUTABLE under per-field
 * LWW (`status` flips to `booked`), NOT append-only. `patientId` and `status` stay cleartext — the
 * Dexie indexes narrow on them before any decryption; everything else (preferred practitioner, the
 * free-text note, the desired horizon) is sealed at rest.
 */
export interface WaitlistEntry extends SyncMeta {
  kind: 'WaitlistEntry'
  patientId: string
  /** Program / specialty the patient waits for (`cpn`, `general-medicine`, …). */
  programId: string
  status: WaitlistStatus
  /** Preferred practitioner (a `User.id`) — absent means "any practitioner suits". Sealed. */
  practitionerId?: string
  /** Visit nature (catalog id from `domain/appointmentType.ts`) carried onto the booking. Sealed. */
  appointmentType?: string
  /** The facility motive the patient waits for (`VisitMotive.id`). Sealed. */
  motiveId?: string
  /** Free-text note from the front desk (may carry a motive — PHI). Sealed. */
  note?: string
  /** Earliest acceptable calendar date ('YYYY-MM-DD') — "not before their return on the 12th". Sealed. */
  desiredFrom?: string
  /** The appointment that satisfied this entry — set with `status: 'booked'`, never cleared. */
  bookedAppointmentId?: string
}

/**
 * Who may book a motive online: anyone on the public page, only patients the facility
 * already knows, or the desk only.
 */
export type MotiveAudience = 'public' | 'returning' | 'staff'

/**
 * What a visit is for, as the facility offers it — "General consultation, 20 min",
 * "Vaccination, 10 min, at the desk only". The motive drives everything a booking
 * decides: its duration, who may book it and where, which clinicians take it, what the patient reads
 * before confirming, and the price the public page shows.
 *
 * Facility configuration, not a patient record: synced so every desk offers the same motives, merged
 * field by field, archived (`active: false`) rather than deleted so every appointment that named it
 * keeps its label. `label` and `instructions` are the facility's own words.
 */
export interface VisitMotive extends SyncMeta {
  kind: 'VisitMotive'
  label: string
  /** Minutes, 5 to 240, by 5. */
  durationMinutes: number
  audience: MotiveAudience
  /** Clinicians (`User.id`) who take it; absent or empty: every clinician who books online. */
  practitionerIds?: string[]
  /** What the patient reads before confirming: what to bring, how to prepare. */
  instructions?: string
  /** The tariff whose price the public page shows (`Tariff.id`). */
  tariffId?: string
  /**
   * A sensitive motive (sexual and reproductive health, mental health…) never appears in a text
   * message, nor in a profile someone else manages. Which motives are sensitive is the facility's
   * call, to validate with its clinical lead.
   */
  sensitive?: boolean
  /** Clinical programme an appointment for this motive opens (`programId`). */
  programId?: string
  /** Display order in every list of motives, smallest first. */
  sortOrder: number
  active: boolean
  /** The fixed visit type (`domain/appointmentType.ts`) this motive replaced, for older appointments. */
  legacyTypeId?: string
}

/**
 * A clinician's agenda: when they receive, and whether patients may book them online.
 * One per clinician, its id derived from theirs so two desks that create it offline create the same
 * row. Configuration, merged field by field like the motives.
 */
export interface PractitionerAgenda extends SyncMeta {
  kind: 'PractitionerAgenda'
  /** The clinician (`User.id`). */
  practitionerId: string
  /** Patients may book this clinician on the public page. */
  onlineBookable: boolean
  /** A patient the facility does not know yet may book this clinician online. */
  acceptsNewPatients: boolean
  /** Specialty code shown on the public page and in the directory (`specialties.ts`). */
  specialty?: string
  /** Languages the clinician speaks, as ISO 639 codes. */
  languages?: string[]
  /** A short presentation, shown on the public page. */
  presentation?: string
  /** The grid free times are offered on, in minutes (`AGENDA_STEPS`). */
  stepMinutes: number
  /** Weekly opening ranges. */
  weekly: WeeklyRange[]
}
