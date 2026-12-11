/**
 * Clinicians' agendas: weekly hours, free-time grid, and online bookability.
 *
 * One agenda per clinician; id is derived from facility + clinician so two desks configuring offline
 * write the same row (server keeps the later write). Synced configuration, no patient data.
 */
import {
  addIsoDays,
  appointmentEnd,
  assertPermissionForContext,
  computeOpenSlots,
  occupiesSlot,
  type OfferedSlot,
  type WeeklyRange,
} from '@kenelafia/api-contract'
import type { PractitionerAgenda, VisitMotive } from '@kenelafia/domain/entities'
import { deterministicUuid } from '@/core/ids'
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import { listAppointmentsInRange } from './appointments'
import { activeUnavailabilityRows } from './practitionerUnavailability'

export type AgendaSettings = Pick<
  PractitionerAgenda,
  | 'onlineBookable'
  | 'acceptsNewPatients'
  | 'specialty'
  | 'languages'
  | 'presentation'
  | 'stepMinutes'
  | 'weekly'
>

/** Default hours: weekdays, morning and afternoon — the clinician edits them. */
export function defaultAgendaSettings(): AgendaSettings {
  const weekdays = [1, 2, 3, 4, 5] as const
  return {
    onlineBookable: false,
    acceptsNewPatients: true,
    stepMinutes: 15,
    weekly: weekdays.flatMap((weekday): WeeklyRange[] => [
      { weekday, start: '08:00', end: '12:00' },
      { weekday, start: '14:00', end: '18:00' },
    ]),
  }
}

export function agendaIdFor(siteId: string, practitionerId: string): Promise<string> {
  return deterministicUuid(siteId, 'practitioner-agenda', practitionerId)
}

export async function listAgendas(repos: Repositories): Promise<Map<string, PractitionerAgenda>> {
  const all = await repos.practitionerAgendas.listActive()
  return new Map(all.map((agenda) => [agenda.practitionerId, agenda]))
}

export async function saveAgenda(
  repos: Repositories,
  practitionerId: string,
  settings: AgendaSettings,
  ctx: WriteContext,
): Promise<PractitionerAgenda> {
  assertPermissionForContext(ctx, 'agenda:configure')
  const id = await agendaIdFor(ctx.siteId, practitionerId)
  const presentation = settings.presentation?.trim() ?? ''
  const fields = {
    onlineBookable: settings.onlineBookable,
    acceptsNewPatients: settings.acceptsNewPatients,
    specialty: settings.specialty ?? '',
    languages: [...(settings.languages ?? [])],
    presentation,
    stepMinutes: settings.stepMinutes,
    weekly: settings.weekly.map((range) => ({ ...range })),
  }
  const existing = await repos.practitionerAgendas.getIncludingDeleted(id)
  if (existing) return repos.practitionerAgendas.update(id, fields, ctx)
  return repos.practitionerAgendas.create({ id, practitionerId, ...fields }, ctx)
}

const NEXT_FREE_HORIZON_DAYS = 60

/**
 * First start on the clinician's grid from `now` that fits the motive and overlaps neither an
 * occupying appointment nor leave. `null` within the horizon or when the clinician has no hours.
 */
export async function nextFreeSlot(
  db: KenelafiaDB,
  repos: Repositories,
  input: { agenda: PractitionerAgenda; motive: VisitMotive; now: string },
): Promise<OfferedSlot | null> {
  const { agenda, motive, now } = input
  if (agenda.weekly.length === 0) return null
  // A motive kept to some clinicians is not this one's to take.
  if (motive.practitionerIds?.length && !motive.practitionerIds.includes(agenda.practitionerId))
    return null
  const today = now.slice(0, 10)
  const last = addIsoDays(today, NEXT_FREE_HORIZON_DAYS)
  const appointments = await listAppointmentsInRange(db, repos, `${today}T00:00:00`, `${last}T00:00:00`)
  const leave = await activeUnavailabilityRows(db, agenda.practitionerId)
  const busy = [
    ...appointments
      .filter((a) => (a.practitionerId ?? '') === agenda.practitionerId && occupiesSlot(a.status))
      .map((a) => ({ start: a.scheduledStart, end: appointmentEnd(a) })),
    ...leave.map((window) => ({ start: window.start, end: window.end })),
  ]
  for (let day = 0; day < NEXT_FREE_HORIZON_DAYS; day++) {
    const date = addIsoDays(today, day)
    const [first] = computeOpenSlots({
      date,
      weekly: agenda.weekly,
      stepMinutes: agenda.stepMinutes,
      motiveId: motive.id,
      durationMinutes: motive.durationMinutes,
      busy,
      earliest: now,
    })
    if (first) return first
  }
  return null
}

/**
 * First open start on one calendar day — when a form captured only a date and must land on a real
 * grid slot, not a blind 09:00 that may be taken or outside hours.
 */
export async function firstOpenSlotOnDay(
  db: KenelafiaDB,
  repos: Repositories,
  input: {
    practitionerId: string
    dateIso: string
    durationMinutes: number
    /** Earliest wall-clock start still acceptable that day; defaults to midnight local. */
    earliest?: string
  },
): Promise<OfferedSlot | null> {
  const agendas = await listAgendas(repos)
  const agenda = agendas.get(input.practitionerId)
  if (!agenda || agenda.weekly.length === 0) return null
  const dayStart = `${input.dateIso}T00:00:00`
  const dayEnd = `${addIsoDays(input.dateIso, 1)}T00:00:00`
  const appointments = await listAppointmentsInRange(db, repos, dayStart, dayEnd)
  const leave = await activeUnavailabilityRows(db, input.practitionerId)
  const busy = [
    ...appointments
      .filter((a) => (a.practitionerId ?? '') === input.practitionerId && occupiesSlot(a.status))
      .map((a) => ({ start: a.scheduledStart, end: appointmentEnd(a) })),
    ...leave.map((window) => ({ start: window.start, end: window.end })),
  ]
  const [first] = computeOpenSlots({
    date: input.dateIso,
    weekly: agenda.weekly,
    stepMinutes: agenda.stepMinutes,
    motiveId: '',
    durationMinutes: input.durationMinutes,
    busy,
    earliest: input.earliest ?? dayStart,
  })
  return first ?? null
}
