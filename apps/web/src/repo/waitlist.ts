import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { WaitlistEntry } from '@kenelafia/domain/entities'
import { assertPermissionForContext } from '@kenelafia/api-contract'

/**
 * Who is waiting for a slot, and which entries can fill a slot a cancellation just freed. FIFO by
 * `createdAt` — the patient who asked first is served first; a preferred-practitioner match only
 * breaks ties above that (see {@link waitlistCandidatesForSlot}).
 */

export interface AddToWaitlistInput {
  patientId: string
  /** Program / specialty the patient waits for (`cpn`, `general-medicine`, …). */
  programId: string
  /** Preferred practitioner — absent means "any practitioner suits". */
  practitionerId?: string
  /** Visit nature (catalog id) carried onto the eventual booking. */
  appointmentType?: string
  /** The facility motive the patient waits for, carried onto the eventual booking. */
  motiveId?: string
  note?: string
  /** Earliest acceptable calendar date ('YYYY-MM-DD'). */
  desiredFrom?: string
}

/** Registers a patient on the waiting list. */
export async function addToWaitlist(
  _db: KenelafiaDB,
  repos: Repositories,
  input: AddToWaitlistInput,
  ctx: WriteContext,
): Promise<WaitlistEntry> {
  assertPermissionForContext(ctx, 'appointment:write')
  const note = input.note?.trim()
  return repos.waitlistEntries.create(
    {
      patientId: input.patientId,
      programId: input.programId,
      status: 'waiting',
      ...(input.practitionerId ? { practitionerId: input.practitionerId } : {}),
      ...(input.appointmentType ? { appointmentType: input.appointmentType } : {}),
      ...(input.motiveId ? { motiveId: input.motiveId } : {}),
      ...(note ? { note } : {}),
      ...(input.desiredFrom ? { desiredFrom: input.desiredFrom } : {}),
    },
    ctx,
  )
}

/** Removes an entry the patient no longer wants (soft delete — the trace survives, the queue forgets). */
export async function removeFromWaitlist(
  _db: KenelafiaDB,
  repos: Repositories,
  id: string,
  ctx: WriteContext,
  reason = 'Waitlist entry removed',
): Promise<WaitlistEntry> {
  assertPermissionForContext(ctx, 'appointment:write')
  return repos.waitlistEntries.softDelete(id, reason, ctx)
}

/**
 * Marks an entry satisfied by `appointmentId` in one write, so the queue exit and its trace cannot
 * be separated by a power cut. The entry leaves `listWaitingEntries` because its status changes,
 * not by deletion — "who waited, since when, served by which appointment" stays reconstructible.
 */
export async function markWaitlistBooked(
  _db: KenelafiaDB,
  repos: Repositories,
  id: string,
  appointmentId: string,
  ctx: WriteContext,
): Promise<WaitlistEntry> {
  assertPermissionForContext(ctx, 'appointment:write')
  return repos.waitlistEntries.update(id, { status: 'booked', bookedAppointmentId: appointmentId }, ctx)
}

/** The live queue, hydrated, first asked first (FIFO by `createdAt`). */
export async function listWaitingEntries(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<WaitlistEntry[]> {
  // Cleartext narrow first ([del+status]); hydration opens the sealed fields (practitioner, note).
  const rows = await db.waitlistEntries.where('[del+status]').equals([0, 'waiting']).toArray()
  const hydrated = await repos.waitlistEntries.hydrateRows(rows)
  return hydrated
    .filter((e): e is WaitlistEntry => e != null)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
}

/** The freed slot a cancellation leaves behind — what a waiting entry is matched against. */
export interface FreedSlot {
  /** Practitioner whose time freed up (absent when the cancelled booking had none). */
  practitionerId?: string
  /** Calendar day ('YYYY-MM-DD') of the freed slot — entries whose `desiredFrom` is later cannot take it. */
  dayIso: string
}

/**
 * Whether one waiting entry can take a freed slot. An entry with no preference takes any slot; one
 * with a preference only takes that practitioner's slot. Program isn't matched — a practitioner's
 * freed time can host whatever visit they cover; the proposal names the entry's program and the
 * human decides. `desiredFrom` after the slot's day excludes the entry.
 */
export function matchesFreedSlot(entry: WaitlistEntry, slot: FreedSlot): boolean {
  if (entry.status !== 'waiting') return false
  if (entry.practitionerId && entry.practitionerId !== slot.practitionerId) return false
  if (entry.desiredFrom && entry.desiredFrom > slot.dayIso) return false
  return true
}

/**
 * Waiting entries able to take a freed slot, best first: preferred-practitioner matches ahead of
 * "any practitioner" entries, FIFO within each group.
 */
export async function waitlistCandidatesForSlot(
  db: KenelafiaDB,
  repos: Repositories,
  slot: FreedSlot,
): Promise<WaitlistEntry[]> {
  const waiting = await listWaitingEntries(db, repos)
  return waiting
    .filter((e) => matchesFreedSlot(e, slot))
    .sort((a, b) => {
      const prefA = a.practitionerId === slot.practitionerId && a.practitionerId != null ? 0 : 1
      const prefB = b.practitionerId === slot.practitionerId && b.practitionerId != null ? 0 : 1
      if (prefA !== prefB) return prefA - prefB
      return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0
    })
}
