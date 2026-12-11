/**
 * The facility's visit motives: what a visit is for, its duration, who may book it.
 *
 * Synced configuration, merged field by field. Never deleted — archiving (`active: false`) removes
 * it from choices while appointments keep its label. Standard motives use ids derived from facility
 * + type so two desks seeding offline create the same rows.
 */
import {
  assertPermissionForContext,
  MOTIVE_MAX_MINUTES,
  MOTIVE_MIN_MINUTES,
} from '@kenelafia/api-contract'
import { APPOINTMENT_TYPES, getAppointmentType } from '@kenelafia/domain/appointmentType'
import type { Appointment, MotiveAudience, VisitMotive } from '@kenelafia/domain/entities'
import { deterministicUuid } from '@/core/ids'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'

export interface MotiveInput {
  label: string
  durationMinutes: number
  audience: MotiveAudience
  practitionerIds?: string[]
  instructions?: string
  tariffId?: string
  sensitive?: boolean
  programId?: string
}

export class MotiveInputError extends Error {
  constructor(readonly field: 'label' | 'durationMinutes') {
    super(`Invalid visit motive: ${field}`)
    this.name = 'MotiveInputError'
  }
}

/** Who may book each standard motive online, and list display order. */
const STANDARD_AUDIENCE: Record<string, MotiveAudience> = {
  consultation: 'public',
  'follow-up': 'returning',
  prevention: 'public',
  counseling: 'public',
  procedure: 'staff',
  extended: 'staff',
}

function checked(input: MotiveInput): MotiveInput {
  const label = input.label.trim()
  if (!label) throw new MotiveInputError('label')
  const minutes = input.durationMinutes
  if (
    !Number.isInteger(minutes) ||
    minutes < MOTIVE_MIN_MINUTES ||
    minutes > MOTIVE_MAX_MINUTES ||
    minutes % 5 !== 0
  ) {
    throw new MotiveInputError('durationMinutes')
  }
  // Empty string / empty array, never `undefined`: the repository skips `undefined` on update.
  return {
    ...input,
    label,
    instructions: input.instructions?.trim() ?? '',
    practitionerIds: [...(input.practitionerIds ?? [])],
  }
}

/** Every motive, archived ones last, then by display order and label. */
export async function listMotives(
  repos: Repositories,
  opts: { includeArchived?: boolean } = {},
): Promise<VisitMotive[]> {
  const all = await repos.visitMotives.listActive()
  return all
    .filter((m) => opts.includeArchived || m.active)
    .sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        a.sortOrder - b.sortOrder ||
        a.label.localeCompare(b.label),
    )
}

export async function createMotive(
  repos: Repositories,
  input: MotiveInput,
  ctx: WriteContext,
): Promise<VisitMotive> {
  assertPermissionForContext(ctx, 'agenda:configure')
  const motive = checked(input)
  const existing = await repos.visitMotives.listActive()
  const sortOrder = existing.reduce((max, m) => Math.max(max, m.sortOrder + 1), 0)
  return repos.visitMotives.create({ ...motive, sortOrder, active: true }, ctx)
}

export async function updateMotive(
  repos: Repositories,
  id: string,
  input: MotiveInput,
  ctx: WriteContext,
): Promise<VisitMotive> {
  assertPermissionForContext(ctx, 'agenda:configure')
  return repos.visitMotives.update(id, checked(input), ctx)
}

/** Take a motive out of every choice, or bring it back. Appointments keep its label either way. */
export async function setMotiveActive(
  repos: Repositories,
  id: string,
  active: boolean,
  ctx: WriteContext,
): Promise<VisitMotive> {
  assertPermissionForContext(ctx, 'agenda:configure')
  return repos.visitMotives.update(id, { active }, ctx)
}

export async function moveMotive(
  repos: Repositories,
  id: string,
  direction: -1 | 1,
  ctx: WriteContext,
): Promise<void> {
  assertPermissionForContext(ctx, 'agenda:configure')
  const ordered = await listMotives(repos)
  const at = ordered.findIndex((m) => m.id === id)
  const other = ordered[at + direction]
  if (at === -1 || !other) return
  const current = ordered[at]
  // Renumber the whole list so two motives with the same order can still be swapped.
  const renumbered = ordered.map((m, i) => ({ id: m.id, sortOrder: i }))
  renumbered[at] = { id: current.id, sortOrder: at + direction }
  renumbered[at + direction] = { id: other.id, sortOrder: at }
  for (const { id: motiveId, sortOrder } of renumbered) {
    const motive = ordered.find((m) => m.id === motiveId)
    if (motive && motive.sortOrder !== sortOrder) {
      await repos.visitMotives.update(motiveId, { sortOrder }, ctx)
    }
  }
}

/**
 * Seed the six standard motives from fixed visit types. Ids derive from facility + type so offline
 * desks create the same rows. Existing ones are left as the facility edited them.
 */
export async function createStandardMotives(
  repos: Repositories,
  labelOf: (typeId: string) => string,
  ctx: WriteContext,
): Promise<VisitMotive[]> {
  assertPermissionForContext(ctx, 'agenda:configure')
  const created: VisitMotive[] = []
  for (const [index, type] of APPOINTMENT_TYPES.entries()) {
    const id = await deterministicUuid(ctx.siteId, 'visit-motive', type.id)
    if (await repos.visitMotives.getIncludingDeleted(id)) continue
    created.push(
      await repos.visitMotives.create(
        {
          id,
          label: labelOf(type.id),
          durationMinutes: type.defaultMinutes,
          audience: STANDARD_AUDIENCE[type.id] ?? 'staff',
          sortOrder: index,
          active: true,
          legacyTypeId: type.id,
        },
        ctx,
      ),
    )
  }
  return created
}

const DEFAULT_MOTIVE_PROGRAM = 'general-medicine'

/**
 * Programme a visit for this motive opens: the one set on the motive, else general medicine. Same
 * for online and desk booking so the desk never chooses a clinical programme.
 */
export function motiveProgramId(motive: Pick<VisitMotive, 'programId'> | undefined): string {
  return motive?.programId || DEFAULT_MOTIVE_PROGRAM
}

/**
 * Motive an appointment was booked for, or — when it only has a legacy visit type — the motive that
 * replaced that type. `undefined` when neither exists.
 */
export function resolveMotive(
  appointment: Pick<Appointment, 'motiveId' | 'appointmentType'>,
  motives: readonly VisitMotive[],
): VisitMotive | undefined {
  if (appointment.motiveId) {
    const named = motives.find((m) => m.id === appointment.motiveId)
    if (named) return named
  }
  if (appointment.appointmentType && getAppointmentType(appointment.appointmentType)) {
    return motives.find((m) => m.legacyTypeId === appointment.appointmentType)
  }
  return undefined
}
