/**
 * Loaders for the facility activity report. Cleartext date axes narrow before hydrate so a
 * multi-year journal is not decrypted wholesale — same discipline as the financial report loader.
 */
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { Appointment, Encounter, PractitionerUnavailability } from '@kenelafia/domain/entities'
import { primaryPerformerId } from '@kenelafia/domain/encounterPerformer'
import { localCodeOf } from '@kenelafia/domain/coding'
import { listAppointmentsInRange } from './appointments'

/**
 * Hydrated sources for {@link buildActivityReport}: encounters whose periodStart day falls in the
 * period (plus a day of slack for datetime stamps), appointments scheduled in the period, and
 * staff unavailability windows that overlap it.
 */
export async function loadActivityReportSources(
  db: KenelafiaDB,
  repos: Repositories,
  periodStart: string,
  periodEnd: string,
): Promise<{
  encounters: Encounter[]
  appointments: Appointment[]
  unavailabilities: PractitionerUnavailability[]
}> {
  // periodStart is a clearKey — filter before hydrate. Inclusive day bounds: a datetime stamp
  // `2026-10-05T09:00:00` still starts with the calendar day.
  const encounterRows = await db.encounters
    .where('del')
    .equals(0)
    .filter((e) => {
      const day = e.periodStart.slice(0, 10)
      return day >= periodStart && day <= periodEnd
    })
    .toArray()
  const encounters = (await repos.encounters.hydrateRows(encounterRows)).filter(
    (e): e is Encounter => e != null,
  )

  // Half-open upper bound: day after periodEnd at midnight, so the last calendar day is included.
  const apptFrom = `${periodStart}T00:00:00`
  const apptTo = `${periodEnd}T24:00:00`
  const appointments = await listAppointmentsInRange(db, repos, apptFrom, apptTo)

  const unavailRows = await db.practitionerUnavailabilities.where('del').equals(0).toArray()
  const allUnavail = (await repos.practitionerUnavailabilities.hydrateRows(unavailRows)).filter(
    (u): u is PractitionerUnavailability => u != null,
  )
  const unavailabilities = allUnavail.filter((u) => {
    const ws = u.start.slice(0, 10)
    const we = u.end.slice(0, 10)
    return ws <= periodEnd && we >= periodStart
  })

  return { encounters, appointments, unavailabilities }
}

export function encounterToActivitySlice(e: Encounter) {
  return {
    id: e.id,
    status: e.status,
    periodStart: e.periodStart,
    createdAt: e.createdAt,
    practitionerId: primaryPerformerId(e),
    typeKey: e.type.text ?? localCodeOf(e.type) ?? '',
  }
}

export function appointmentToActivitySlice(a: Appointment) {
  return {
    id: a.id,
    status: a.status,
    scheduledStart: a.scheduledStart,
    checkedInAt: a.checkedInAt,
    practitionerId: a.practitionerId,
    appointmentType: a.appointmentType,
    encounterId: a.encounterId,
    origin: a.origin,
  }
}

export function unavailabilityToActivitySlice(u: PractitionerUnavailability) {
  return {
    practitionerId: u.practitionerId,
    start: u.start,
    end: u.end,
    reason: u.reason,
  }
}
