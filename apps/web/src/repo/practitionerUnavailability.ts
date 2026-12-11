import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { PractitionerUnavailability, UnavailabilityReason } from '@kenelafia/domain/entities'
import { assertPermissionForContext, normalizeLocalDateTime } from '@kenelafia/api-contract'
import { findUnavailabilityConflicts } from '@kenelafia/domain/appointmentSlot'

export interface DeclareUnavailabilityInput {
  /** The practitioner (a `User.id`) declared not bookable. */
  practitionerId: string
  /** Local wall-clock window `[start, end)`, same format as `Appointment.scheduledStart`. */
  start: string
  end: string
  reason?: UnavailabilityReason
  /** Optional free-text note (sealed — may carry a personal reason). */
  note?: string
}

/**
 * Thrown when a booking overlaps a declared unavailability window — carries the overlapping windows
 * so the UI can name the reason ("en congé", "en formation"). A hard block, distinct from the
 * slot/room clash the caller merely warns about: booking onto a declared leave is never legitimate.
 * Thrown before any occurrence is written, so a recurring series never lands half-booked.
 */
export class PractitionerUnavailableError extends Error {
  /** Stable discriminant for `ui/common/errorMessage.ts` — the booking form shows a localized refusal. */
  readonly code = 'PRACTITIONER_UNAVAILABLE'
  constructor(
    readonly conflicts: readonly PractitionerUnavailability[],
    /** The requested slot start that hit a window — the earliest one for a series. */
    readonly slotStart: string,
  ) {
    super('Practitioner is unavailable during the requested slot.')
    this.name = 'PractitionerUnavailableError'
  }
}

/**
 * Declares a window during which `practitionerId` is not bookable (leave, on-call, training).
 *
 * `practitionerId`/`start`/`end`/`reason` are cleartext clearKeys (the booking refusal reads them
 * without a key); only `note` is sealed. Refuses an empty or inverted window rather than storing one a
 * half-open overlap would silently never match.
 */
export async function declareUnavailability(
  _db: KenelafiaDB,
  repos: Repositories,
  input: DeclareUnavailabilityInput,
  ctx: WriteContext,
): Promise<PractitionerUnavailability> {
  assertPermissionForContext(ctx, 'appointment:write')
  const start = normalizeLocalDateTime(input.start)
  const end = normalizeLocalDateTime(input.end)
  if (!(start < end)) throw new Error('Unavailability window end must be after its start.')
  const trimmedNote = input.note?.trim()
  return repos.practitionerUnavailabilities.create(
    {
      practitionerId: input.practitionerId,
      start,
      end,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
    },
    ctx,
  )
}

/** Cancels a declared window (soft delete) — the leave was shortened away or entered by mistake. */
export async function cancelUnavailability(
  _db: KenelafiaDB,
  repos: Repositories,
  id: string,
  ctx: WriteContext,
  reason = 'Unavailability cancelled',
): Promise<PractitionerUnavailability> {
  assertPermissionForContext(ctx, 'appointment:write')
  return repos.practitionerUnavailabilities.softDelete(id, reason, ctx)
}

/**
 * Active unavailability windows for one practitioner, raw from Dexie (soft-deleted excluded via the
 * `[del+practitionerId]` index). `practitionerId`/`start`/`end`/`reason` are cleartext clearKeys, so
 * the overlap check reads them with no decryption and no DEK — only `note` stays sealed, so the
 * refusal still works on a station that cannot open the envelope.
 */
export async function activeUnavailabilityRows(
  db: KenelafiaDB,
  practitionerId: string,
): Promise<PractitionerUnavailability[]> {
  return db.practitionerUnavailabilities
    .where('[del+practitionerId]')
    .equals([0, practitionerId])
    .toArray()
}

/**
 * Throws {@link PractitionerUnavailableError} if `[start, end)` overlaps a window in `windows` — the
 * pre-check the booking write path runs before creating an appointment. Split from the Dexie read so a
 * recurring series fetches the windows once and tests every occurrence in memory.
 */
export function assertPractitionerAvailable(
  practitionerId: string,
  start: string,
  end: string,
  windows: readonly PractitionerUnavailability[],
): void {
  const conflicts = findUnavailabilityConflicts(
    practitionerId,
    normalizeLocalDateTime(start),
    normalizeLocalDateTime(end),
    windows,
  )
  if (conflicts.length > 0) {
    throw new PractitionerUnavailableError(conflicts, normalizeLocalDateTime(start))
  }
}
