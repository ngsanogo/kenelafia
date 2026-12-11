import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type {
  Appointment,
  AppointmentOrigin,
  AppointmentStatus,
  PractitionerUnavailability,
} from '@kenelafia/domain/entities'
import {
  assertPermissionForContext,
  DEFAULT_APPOINTMENT_MINUTES,
  addMinutes,
  minutesBetween,
  normalizeLocalDateTime,
  appointmentEnd,
} from '@kenelafia/api-contract'
import { nowLocalDateTimeIso } from '@/core/clock'
import { deterministicUuid, newUuid } from '@/core/ids'
import { mergedAliasIds } from './patients'
import {
  findResourceConflicts,
  findSlotConflicts,
  type SlotCandidate,
} from '@kenelafia/domain/appointmentSlot'
import {
  isValidRecurrence,
  recurringStarts,
  type RecurrenceRule,
} from '@kenelafia/domain/appointmentRecurrence'
import { appointmentTypeDefaultMinutes } from '@kenelafia/domain/appointmentType'
import { activeUnavailabilityRows, assertPractitionerAvailable } from './practitionerUnavailability'

export interface CreateAppointmentInput {
  /** A fixed id, for an appointment several workstations may each create (an online booking's). */
  id?: string
  patientId: string
  programId: string
  scheduledStart: string
  scheduledEnd?: string
  /**
   * Duration in minutes — alternative to `scheduledEnd`, which we derive. When absent, we fall back to
   * the {@link appointmentType}'s catalog default, then to `DEFAULT_APPOINTMENT_MINUTES`.
   */
  durationMinutes?: number
  /** Visit nature (catalog id) — sets the default duration when `durationMinutes`/`scheduledEnd` are absent. */
  appointmentType?: string
  /** The facility motive booked; the caller passes its duration as `durationMinutes`. */
  motiveId?: string
  /** How the appointment was made; the desk's own bookings when absent. */
  origin?: AppointmentOrigin
  reason?: string
  notes?: string
  practitionerId?: string
  /** Bookable resource (room/box/equipment) for room-clash detection. */
  resourceId?: string
  /**
   * Fixed series id for a recurring booking that must be safe to repeat after a cut (a waitlist
   * entry's). Absent ⇒ a fresh series.
   */
  seriesId?: string
}

/**
 * Slot length for a booking: an explicit `durationMinutes` wins, else the appointment type's catalog
 * default, else the 30-min fallback. One place so `createAppointment` and `createRecurringAppointments`
 * cannot diverge on how a type maps to a duration.
 */
function resolveDurationMinutes(input: CreateAppointmentInput): number {
  return (
    input.durationMinutes ??
    appointmentTypeDefaultMinutes(input.appointmentType) ??
    DEFAULT_APPOINTMENT_MINUTES
  )
}

/**
 * Creates a scheduled appointment.
 *
 * Does not block on a slot/room clash: over-booking is a legitimate daily practice, so the caller
 * queries {@link listSlotConflicts} / {@link listResourceConflicts} and displays it; the caregiver
 * decides.
 *
 * Does block, hard, on a declared `PractitionerUnavailability`: a leave/on-call/training window is a
 * refusal to book, not a busy slot. The check reads only cleartext keys, so it holds on any station,
 * with or without a DEK.
 */
export async function createAppointment(
  db: KenelafiaDB,
  repos: Repositories,
  input: CreateAppointmentInput,
  ctx: WriteContext,
): Promise<Appointment> {
  assertPermissionForContext(ctx, 'appointment:write')
  const scheduledStart = normalizeLocalDateTime(input.scheduledStart)
  const scheduledEnd = input.scheduledEnd
    ? normalizeLocalDateTime(input.scheduledEnd)
    : addMinutes(scheduledStart, resolveDurationMinutes(input))
  const practitionerId = input.practitionerId ?? ctx.userId
  const windows = await activeUnavailabilityRows(db, practitionerId)
  assertPractitionerAvailable(practitionerId, scheduledStart, scheduledEnd, windows)
  return repos.appointments.create(
    {
      ...(input.id ? { id: input.id } : {}),
      patientId: input.patientId,
      programId: input.programId,
      scheduledStart,
      scheduledEnd,
      status: 'booked',
      appointmentType: input.appointmentType,
      motiveId: input.motiveId,
      origin: input.origin ?? 'desk',
      reason: input.reason,
      notes: input.notes,
      practitionerId,
      resourceId: input.resourceId,
    },
    ctx,
  )
}

/**
 * Creates a recurring series: one concrete `Appointment` per occurrence, sharing a fresh `seriesId`.
 * Materialized on purpose, so conflict detection, sync and per-occurrence edits/cancels need no
 * special case. Like {@link createAppointment}, does not block on a slot/room clash; the caller
 * warns and the caregiver decides. Returns the occurrences, oldest first.
 *
 * Refuses the whole series, before writing any occurrence, if even one overlaps a declared
 * `PractitionerUnavailability` — fail-closed, so a leave is never half-booked around. The
 * practitioner's windows are fetched once; every occurrence shares the same duration, practitioner,
 * program, resource and reason, with only the start advancing (`recurringStarts`).
 *
 * Each occurrence's id comes from the series id and its start, so creating the series again after a
 * cut between two writes finds what was already written instead of booking a second half.
 */
export async function createRecurringAppointments(
  db: KenelafiaDB,
  repos: Repositories,
  input: CreateAppointmentInput,
  rule: RecurrenceRule,
  ctx: WriteContext,
): Promise<Appointment[]> {
  assertPermissionForContext(ctx, 'appointment:write')
  if (!isValidRecurrence(rule)) throw new Error('Invalid recurrence rule.')
  const firstStart = normalizeLocalDateTime(input.scheduledStart)
  const durationMinutes = input.scheduledEnd
    ? (input.durationMinutes ?? minutesBetween(firstStart, normalizeLocalDateTime(input.scheduledEnd)))
    : resolveDurationMinutes(input)
  const practitionerId = input.practitionerId ?? ctx.userId
  // Materialize the starts so the availability pre-check and the writes see the same occurrences,
  // and fetch the windows once: refusing before any write keeps a series from landing half-booked.
  const starts = [...recurringStarts(firstStart, rule)]
  const windows = await activeUnavailabilityRows(db, practitionerId)
  for (const start of starts) {
    assertPractitionerAvailable(practitionerId, start, addMinutes(start, durationMinutes), windows)
  }
  const seriesId = input.seriesId?.trim() || newUuid()
  const created: Appointment[] = []
  for (const start of starts) {
    const id = await deterministicUuid(ctx.siteId, 'recurring-appointment', seriesId, start)
    const existing = await repos.appointments.getIncludingDeleted(id)
    if (existing && existing.deletedAt == null) {
      created.push(existing)
      continue
    }
    created.push(
      await repos.appointments.create(
        {
          id,
          patientId: input.patientId,
          programId: input.programId,
          scheduledStart: start,
          scheduledEnd: addMinutes(start, durationMinutes),
          status: 'booked',
          appointmentType: input.appointmentType,
          motiveId: input.motiveId,
          origin: input.origin ?? 'desk',
          reason: input.reason,
          notes: input.notes,
          practitionerId,
          resourceId: input.resourceId,
          seriesId,
          recurrence: rule,
        },
        ctx,
      ),
    )
  }
  return created
}

/**
 * Same-practitioner appointments overlapping the target slot (earliest first).
 *
 * The query only fetches a cheap superset — the exact rule (practitioner, occupying status,
 * half-open overlap) lives in `findSlotConflicts`, pure and tested. The window extends one day on
 * each side: a 23:45 appointment bites into the next day, and none lasts more than 24 h. Index
 * `[del+scheduledStart]` makes this window nearly free.
 */
export async function listSlotConflicts(
  db: KenelafiaDB,
  repos: Repositories,
  candidate: SlotCandidate,
): Promise<Appointment[]> {
  const DAY_MINUTES = 24 * 60
  const from = addMinutes(candidate.start, -DAY_MINUTES)
  const to = addMinutes(candidate.end, DAY_MINUTES)
  // `repos` is not decorative here: `findSlotConflicts` compares `practitionerId`, which is sealed —
  // without decryption, double-booking detection finds nothing.
  const window = await listAppointmentsInRange(db, repos, from, to)
  return findSlotConflicts(candidate, window)
}

/**
 * Appointments occupying the same resource (room/box/equipment) that overlap the target slot. Same
 * windowed superset as {@link listSlotConflicts}; `resourceId` is sealed, so the window is read
 * hydrated. Empty when the candidate books no resource.
 */
export async function listResourceConflicts(
  db: KenelafiaDB,
  repos: Repositories,
  candidate: SlotCandidate,
): Promise<Appointment[]> {
  if (!candidate.resourceId) return []
  const DAY_MINUTES = 24 * 60
  const from = addMinutes(candidate.start, -DAY_MINUTES)
  const to = addMinutes(candidate.end, DAY_MINUTES)
  const window = await listAppointmentsInRange(db, repos, from, to)
  return findResourceConflicts(candidate, window)
}

export async function updateAppointmentStatus(
  _db: KenelafiaDB,
  repos: Repositories,
  appointmentId: string,
  status: AppointmentStatus,
  ctx: WriteContext,
  encounterId?: string,
): Promise<Appointment> {
  assertPermissionForContext(ctx, 'appointment:write')
  return repos.appointments.update(
    appointmentId,
    { status, ...(encounterId ? { encounterId } : {}) },
    ctx,
  )
}

/**
 * Links an appointment to the visit opened for it, as soon as the visit starts or is resumed: the
 * patient is then in consultation, not waiting. Only an appointment still to be seen
 * (booked or checked in) is linked; an appointment already linked to this visit is left alone.
 */
export async function linkAppointmentToVisit(
  _db: KenelafiaDB,
  repos: Repositories,
  appointmentId: string,
  encounterId: string,
  ctx: WriteContext,
): Promise<void> {
  assertPermissionForContext(ctx, 'appointment:write')
  const appointment = await repos.appointments.get(appointmentId)
  if (!appointment || appointment.encounterId === encounterId) return
  if (appointment.status !== 'booked' && appointment.status !== 'checked-in') return
  await repos.appointments.update(appointmentId, { encounterId }, ctx)
}

/**
 * Marks the patient as arrived. Stamps `checkedInAt` in the same journalled write as the status
 * (like `cancelAppointment` does for its reason): the waiting room orders by real arrival, not by
 * plan, and a two-write version could lose the stamp to a power cut between them. The stamp is local
 * wall-clock so it orders against `scheduledStart` (the sort fallback for pre-field rows).
 */
export async function checkInAppointment(
  _db: KenelafiaDB,
  repos: Repositories,
  appointmentId: string,
  ctx: WriteContext,
): Promise<Appointment> {
  assertPermissionForContext(ctx, 'appointment:write')
  return repos.appointments.update(
    appointmentId,
    { status: 'checked-in', checkedInAt: nowLocalDateTimeIso() },
    ctx,
  )
}

/**
 * Cancels an appointment, optionally recording why. `cancelReason` is distinct from the booking
 * `reason` and is what a later absenteeism analysis reads. Written directly (not via
 * `updateAppointmentStatus`) so the status and the reason land in one journalled write. A blank
 * reason is omitted rather than stored empty.
 */
export async function cancelAppointment(
  _db: KenelafiaDB,
  repos: Repositories,
  appointmentId: string,
  ctx: WriteContext,
  reason?: string,
): Promise<Appointment> {
  assertPermissionForContext(ctx, 'appointment:write')
  const trimmed = reason?.trim()
  return repos.appointments.update(
    appointmentId,
    { status: 'cancelled', ...(trimmed ? { cancelReason: trimmed } : {}) },
    ctx,
  )
}

export interface CancelSeriesOptions {
  /** Recorded on every cancelled occurrence (the shared motive for stopping the series). */
  reason?: string
  /**
   * Only cancel occurrences at or after this wall-clock datetime — "cancel the REST of the series"
   * (leave past/done occurrences alone). Omitted cancels every still-bookable occurrence.
   */
  notBefore?: string
}

/**
 * Cancels the still-bookable occurrences of a recurring series in bulk.
 *
 * A series is scoped to one patient, so its occurrences are reached through the patient's
 * appointments (merge aliases included) filtered by `seriesId` — sealed, hence read hydrated, never
 * a raw Dexie scan. Only `booked` occurrences are touched. Per-occurrence cancel stays
 * {@link cancelAppointment}. Returns what was cancelled (empty for a blank id or nothing left to
 * cancel).
 */
export async function cancelAppointmentSeries(
  db: KenelafiaDB,
  repos: Repositories,
  seriesId: string,
  patientId: string,
  ctx: WriteContext,
  opts: CancelSeriesOptions = {},
): Promise<Appointment[]> {
  assertPermissionForContext(ctx, 'appointment:write')
  const sid = seriesId.trim()
  if (!sid) return []
  const notBefore = opts.notBefore ? normalizeLocalDateTime(opts.notBefore) : undefined
  const targets = (await listPatientAppointments(db, repos, patientId)).filter(
    (a) =>
      a.seriesId?.trim() === sid &&
      a.status === 'booked' &&
      (notBefore == null || a.scheduledStart >= notBefore),
  )
  const cancelled: Appointment[] = []
  for (const a of targets) {
    cancelled.push(await cancelAppointment(db, repos, a.id, ctx, opts.reason))
  }
  return cancelled
}

/**
 * An appointment can only be rescheduled while it is still `booked`.
 *
 * A checked-in patient is already at the desk; a completed/cancelled/no-show slot is terminal. Moving
 * one is a data-entry mistake, not a reschedule, so the write path refuses it before any change. The
 * `code` lets `ui/common/errorMessage.ts` show a localized reason when a peer station has advanced
 * the appointment out of `booked` between the modal opening and its submission (per-field LWW).
 */
export class AppointmentNotReschedulableError extends Error {
  readonly code = 'APPOINTMENT_NOT_RESCHEDULABLE'
  constructor(readonly status: AppointmentStatus) {
    super(`A ${status} appointment cannot be rescheduled.`)
    this.name = 'AppointmentNotReschedulableError'
  }
}

/** Fields a reschedule/edit may change on an existing appointment. */
export interface RescheduleAppointmentInput {
  /** New start (local wall-clock). Omit to keep the current start and change only other fields. */
  scheduledStart?: string
  /** New explicit end — an alternative to {@link durationMinutes}. */
  scheduledEnd?: string
  /** New duration in minutes. When both this and {@link scheduledEnd} are omitted the slot keeps its length. */
  durationMinutes?: number
  /** Reassign the practitioner (a `User.id`). */
  practitionerId?: string
  /**
   * Change the booked resource (room/box/equipment). A blank value is ignored, not a clear:
   * clearing a sealed field under per-field LWW is a separate concern, out of scope here.
   */
  resourceId?: string
  /** Change the visit nature (catalog id from `domain/appointmentType.ts`). A blank value is ignored. */
  appointmentType?: string
  /** Change the facility motive. A blank value is ignored. */
  motiveId?: string
}

/**
 * Builds the minimal patch for a reschedule: only fields that actually change are returned, so an
 * unchanged field is never rewritten or resealed — except start/end, which move together. Sync
 * merges field by field, last writer wins; if one station moved both and another only shortened the
 * end, merging them independently could produce a start after its end — an interval nobody can book
 * yet the public page would still offer. The new end comes from an explicit duration, else an
 * explicit end, else the slot's current length carried onto the new start.
 */
function reschedulePatch(
  target: Pick<
    Appointment,
    'scheduledStart' | 'scheduledEnd' | 'practitionerId' | 'resourceId' | 'appointmentType' | 'motiveId'
  >,
  input: RescheduleAppointmentInput,
): Partial<Appointment> {
  const currentEnd = appointmentEnd(target)
  const currentDuration = minutesBetween(target.scheduledStart, currentEnd)
  const newStart =
    input.scheduledStart != null ? normalizeLocalDateTime(input.scheduledStart) : target.scheduledStart
  const durationMinutes =
    input.durationMinutes ??
    (input.scheduledEnd != null
      ? minutesBetween(newStart, normalizeLocalDateTime(input.scheduledEnd))
      : currentDuration)
  const newEnd = addMinutes(newStart, durationMinutes)
  const patch: Partial<Appointment> = {}
  if (newStart !== target.scheduledStart || newEnd !== currentEnd) {
    patch.scheduledStart = newStart
    patch.scheduledEnd = newEnd
  }
  const practitionerId = input.practitionerId?.trim()
  if (practitionerId && practitionerId !== target.practitionerId) patch.practitionerId = practitionerId
  const resourceId = input.resourceId?.trim()
  if (resourceId && resourceId !== target.resourceId) patch.resourceId = resourceId
  const appointmentType = input.appointmentType?.trim()
  if (appointmentType && appointmentType !== target.appointmentType)
    patch.appointmentType = appointmentType
  const motiveId = input.motiveId?.trim()
  if (motiveId && motiveId !== target.motiveId) patch.motiveId = motiveId
  return patch
}

/** True when a patch moves the slot or the practitioner — the only changes that re-open the leave check. */
function movesSlotOrPractitioner(patch: Partial<Appointment>): boolean {
  return patch.scheduledStart != null || patch.scheduledEnd != null || patch.practitionerId != null
}

/**
 * Moves/edits a single booked appointment. One occurrence of a materialized series is a real
 * appointment, so this is also how a series is edited per-occurrence.
 *
 * Warn-never-block for slot/room clashes, like {@link createAppointment}: the caller queries
 * {@link listSlotConflicts} / {@link listResourceConflicts} with `excludeAppointmentId:
 * appointmentId` (so it never clashes with itself) and displays the result; the caregiver decides.
 * Re-runs the hard `PractitionerUnavailability` pre-check when the slot or the practitioner
 * changes — a leave declared since the booking must refuse the move. Refuses a non-`booked`
 * appointment ({@link AppointmentNotReschedulableError}). An empty change returns it untouched.
 */
export async function rescheduleAppointment(
  db: KenelafiaDB,
  repos: Repositories,
  appointmentId: string,
  input: RescheduleAppointmentInput,
  ctx: WriteContext,
): Promise<Appointment> {
  assertPermissionForContext(ctx, 'appointment:write')
  const target = await repos.appointments.get(appointmentId)
  if (!target) throw new Error(`Appointment ${appointmentId} not found.`)
  if (target.status !== 'booked') throw new AppointmentNotReschedulableError(target.status)
  const patch = reschedulePatch(target, input)
  if (Object.keys(patch).length === 0) return target
  if (movesSlotOrPractitioner(patch)) {
    const practitionerId = patch.practitionerId ?? target.practitionerId ?? ctx.userId
    const start = patch.scheduledStart ?? target.scheduledStart
    const end = patch.scheduledEnd ?? appointmentEnd(target)
    const windows = await activeUnavailabilityRows(db, practitionerId)
    assertPractitionerAvailable(practitionerId, start, end, windows)
  }
  return repos.appointments.update(appointmentId, patch, ctx)
}

/** How a whole recurring series is edited in bulk. */
export interface RescheduleSeriesInput {
  /**
   * Shift EVERY affected occurrence's start by this many minutes (may be negative) — "move the whole
   * series 30 min later". Occurrences keep their own dates and cadence; only the clock time moves.
   */
  startShiftMinutes?: number
  /** New duration (minutes) applied to every affected occurrence. */
  durationMinutes?: number
  /** Reassign the practitioner for every affected occurrence (a `User.id`). */
  practitionerId?: string
  /** Change the resource for every affected occurrence. */
  resourceId?: string
  /** Change the visit nature for every affected occurrence. */
  appointmentType?: string
  /** Change the facility motive for every affected occurrence. */
  motiveId?: string
}

/**
 * Edits the still-`booked` occurrences of a recurring series in bulk. Mirrors
 * {@link cancelAppointmentSeries}: scoped to one patient, reached through the patient's appointments
 * (merge aliases included) filtered by `seriesId`; only `booked` occurrences are touched;
 * `notBefore` limits it to the rest of the series. Per-occurrence edit stays
 * {@link rescheduleAppointment}.
 *
 * Fail-closed like {@link createRecurringAppointments}: the `PractitionerUnavailability` pre-check
 * runs over every affected occurrence's new slot before any write, so a bulk move never lands part
 * of a series onto a declared leave. Returns the occurrences it changed.
 *
 * A relative shift applied to the starts as they are now would double-move what a cut already
 * wrote. Pass `baselineStarts` (the starts when the edit was decided) so a retry targets the same
 * absolute times; occurrences already at their target are skipped.
 */
export async function rescheduleAppointmentSeries(
  db: KenelafiaDB,
  repos: Repositories,
  seriesId: string,
  patientId: string,
  input: RescheduleSeriesInput,
  ctx: WriteContext,
  opts: { notBefore?: string; baselineStarts?: Readonly<Record<string, string>> } = {},
): Promise<Appointment[]> {
  assertPermissionForContext(ctx, 'appointment:write')
  const sid = seriesId.trim()
  if (!sid) return []
  const notBefore = opts.notBefore ? normalizeLocalDateTime(opts.notBefore) : undefined
  const targets = (await listPatientAppointments(db, repos, patientId)).filter(
    (a) =>
      a.seriesId?.trim() === sid &&
      a.status === 'booked' &&
      (notBefore == null || a.scheduledStart >= notBefore),
  )
  const shift = input.startShiftMinutes ?? 0
  const plans = targets
    .map((a) => {
      const baseStart = opts.baselineStarts?.[a.id] ?? a.scheduledStart
      return {
        appointment: a,
        patch: reschedulePatch(a, {
          ...(shift !== 0 ? { scheduledStart: addMinutes(baseStart, shift) } : {}),
          ...(input.durationMinutes != null ? { durationMinutes: input.durationMinutes } : {}),
          ...(input.practitionerId ? { practitionerId: input.practitionerId } : {}),
          ...(input.resourceId ? { resourceId: input.resourceId } : {}),
          ...(input.appointmentType ? { appointmentType: input.appointmentType } : {}),
          ...(input.motiveId ? { motiveId: input.motiveId } : {}),
        }),
      }
    })
    .filter((p) => Object.keys(p.patch).length > 0)
  if (plans.length === 0) return []
  // Pre-check availability for every occurrence whose slot/practitioner moved, fetching each distinct
  // practitioner's windows once: any hit throws before the write loop, so the series is never
  // half-moved.
  const windowsByPractitioner = new Map<string, PractitionerUnavailability[]>()
  for (const { appointment, patch } of plans) {
    if (!movesSlotOrPractitioner(patch)) continue
    const practitionerId = patch.practitionerId ?? appointment.practitionerId ?? ctx.userId
    let windows = windowsByPractitioner.get(practitionerId)
    if (!windows) {
      windows = await activeUnavailabilityRows(db, practitionerId)
      windowsByPractitioner.set(practitionerId, windows)
    }
    assertPractitionerAvailable(
      practitionerId,
      patch.scheduledStart ?? appointment.scheduledStart,
      patch.scheduledEnd ?? appointmentEnd(appointment),
      windows,
    )
  }
  const updated: Appointment[] = []
  for (const { appointment, patch } of plans) {
    updated.push(await repos.appointments.update(appointment.id, patch, ctx))
  }
  return updated
}

/** A patient who came, was seen or was cancelled cannot be marked absent. */
export class AppointmentNoShowRefusedError extends Error {
  readonly code = 'APPOINTMENT_NO_SHOW_REFUSED'
  constructor(readonly status: AppointmentStatus) {
    super(`A ${status} appointment cannot be marked no-show.`)
    this.name = 'AppointmentNoShowRefusedError'
  }
}

/**
 * Marks an appointment as NO-SHOW (patient did not come) — exits the follow-up worklist. Only a
 * `booked` one: a screen read before a peer's check-in synced must not turn an arrived patient into
 * an absent one ({@link AppointmentNoShowRefusedError}).
 */
export async function markNoShowAppointment(
  db: KenelafiaDB,
  repos: Repositories,
  appointmentId: string,
  ctx: WriteContext,
): Promise<Appointment> {
  assertPermissionForContext(ctx, 'appointment:write')
  const target = await repos.appointments.get(appointmentId)
  if (!target) throw new Error(`Appointment ${appointmentId} not found.`)
  if (target.status !== 'booked') throw new AppointmentNoShowRefusedError(target.status)
  return updateAppointmentStatus(db, repos, appointmentId, 'no-show', ctx)
}

/** Patient appointments, soonest to latest. */
export async function listPatientAppointments(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  from?: string,
): Promise<Appointment[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.appointments.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  // `scheduledStart` is cleartext: filter stays on the raw row. `reason` is sealed.
  const filtered = from ? rows.filter((a) => a.scheduledStart >= from) : rows
  return (await hydrateAll(repos, filtered)).sort((a, b) =>
    a.scheduledStart < b.scheduledStart ? -1 : a.scheduledStart > b.scheduledStart ? 1 : 0,
  )
}

/**
 * Hydrates rows read from a Dexie index.
 *
 * `sealOptions.ts` keeps `patientId`, `programId`, `scheduledStart` and `status` cleartext but not
 * `practitionerId`, `scheduledEnd` or `reason`. Without decryption, the agenda would stack every
 * appointment in the connected caregiver's column, show no practitioner name, leave the reason
 * empty, and — most silent — make `findSlotConflicts` compare all-`undefined` `practitionerId`, so
 * no double-booking would ever be detected.
 */
async function hydrateAll(repos: Repositories, rows: readonly Appointment[]): Promise<Appointment[]> {
  const full = await repos.appointments.hydrateRows(rows)
  return full.filter((a): a is Appointment => a != null)
}

/** Site agenda over window [from, to). */
export async function listAppointmentsInRange(
  db: KenelafiaDB,
  repos: Repositories,
  from: string,
  to: string,
): Promise<Appointment[]> {
  const rows = await db.appointments
    .where('[del+scheduledStart]')
    .between([0, from], [0, to], true, false)
    .toArray()
  return (await hydrateAll(repos, rows)).sort((a, b) => (a.scheduledStart < b.scheduledStart ? -1 : 1))
}

/**
 * Patients checked in on `dayIso` whose visit has not started yet, first arrived first. Checked in
 * and linked to no visit is waiting; starting or finishing the visit (`encounterWorkflow.ts`) takes
 * it off this list.
 *
 * Ordering reads the hydrated `checkedInAt` (sealed at rest); rows checked in before the field
 * existed sort by `scheduledStart` instead — visible late in the queue rather than invisible.
 */
export async function listWaitingRoom(
  db: KenelafiaDB,
  repos: Repositories,
  dayIso: string,
): Promise<Appointment[]> {
  // Cleartext narrow first (status + scheduledStart are clearKeys), hydrate only the day's arrivals.
  const rows = await db.appointments
    .where('[del+scheduledStart]')
    .between([0, `${dayIso}T00:00:00`], [0, `${dayIso}T24:00:00`], true, false)
    .filter((a) => a.status === 'checked-in')
    .toArray()
  const waiting = (await hydrateAll(repos, rows)).filter((a) => !a.encounterId)
  return waiting.sort((a, b) => {
    const ka = a.checkedInAt ?? a.scheduledStart
    const kb = b.checkedInAt ?? b.scheduledStart
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
}

/** Upcoming active appointments (booked / checked-in), bounded via the scheduledStart index. */
export async function upcomingAppointments(
  db: KenelafiaDB,
  from: string,
  limit = 50,
): Promise<Appointment[]> {
  // Far-future upper bound keeps this within a clinic horizon without scanning the whole table;
  // status filters in memory afterward (low cardinality of booked/checked-in among upcoming rows).
  const horizon = '9999-12-31T23:59:59.999Z'
  const rows = await db.appointments
    .where('[del+scheduledStart]')
    .between([0, from], [0, horizon], true, true)
    .filter((a) => a.status === 'booked' || a.status === 'checked-in')
    .limit(limit)
    .toArray()
  return rows.sort((a, b) => (a.scheduledStart < b.scheduledStart ? -1 : 1))
}
