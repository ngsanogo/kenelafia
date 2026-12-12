/**
 * Encounter ↔ appointment workflow — SSOT to close a visit and schedule follow-up.
 *
 * Each write is its own transaction, so a power cut can fall between two. The visit is finished
 * last: until then it stays open, the screens offer to resume it, and finishing it again does only
 * what is missing (the source appointment is completed once, the follow-up has a fixed id).
 */
import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { WriteContext } from './repository'
import type { Encounter } from '@kenelafia/domain/entities'
import type { ProgramId } from '@kenelafia/domain/programs'
import { canWithOverrides, normalizeLocalDateTime } from '@kenelafia/api-contract'
import { appointmentTypeDefaultMinutes } from '@kenelafia/domain/appointmentType'
import { finishEncounter } from './clinical'
import { createAppointment, listPatientAppointments, updateAppointmentStatus } from './appointments'
import { applyPathwayRulesForVisit } from './programs'
import { reportEvent } from '@/core/observability'
import { firstOpenSlotOnDay } from './practitionerAgendas'
import { deterministicUuid } from '@/core/ids'

/** Visit nature written onto an encounter-driven next appointment — a follow-up, not a fresh consult. */
const ENCOUNTER_FOLLOW_UP_TYPE = 'follow-up'

export interface FinishEncounterFollowUp {
  patientId: string
  /** Program for the next appointment (defaults to the current program). */
  nextProgramId: ProgramId
  nextAppointmentDate?: string
  nextReason?: string
  /** Source appointment to mark completed and link to this encounter. */
  sourceAppointmentId?: string
}

/** Wall-clock start for the next appointment: honour a full datetime; otherwise pick the agenda grid. */
async function resolveFollowUpScheduledStart(
  db: KenelafiaDB,
  repos: Repositories,
  practitionerId: string,
  nextAppointmentDate: string,
): Promise<string> {
  if (nextAppointmentDate.includes('T')) {
    return normalizeLocalDateTime(nextAppointmentDate)
  }
  const dateIso = nextAppointmentDate.slice(0, 10)
  const durationMinutes = appointmentTypeDefaultMinutes(ENCOUNTER_FOLLOW_UP_TYPE) ?? 15
  const slot = await firstOpenSlotOnDay(db, repos, {
    practitionerId,
    dateIso,
    durationMinutes,
  })
  return slot?.start ?? `${dateIso}T09:00:00`
}

/**
 * Closes a consultation and synchronizes the appointment chain. A session that may not write an
 * appointment (its facility does not run the agenda) closes the visit all the same: the next date
 * stays on the visit, and no appointment is booked or moved.
 */
export async function finishEncounterWithFollowUp(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  at: string,
  ctx: WriteContext,
  followUp: FinishEncounterFollowUp,
): Promise<Encounter> {
  // Pathway rules see every observation of the consultation: the form wrote them before this call.
  // Best-effort by design: the clinical record is already committed, and a malformed
  // catalogue entry must not turn a successful save into an error the clinician cannot act on.
  // `validateProgramPathways` is what keeps the catalogue trustworthy, at build time. Run again
  // after a cut, they write nothing: a pathway already in a state is not moved into it twice.
  try {
    await applyPathwayRulesForVisit(db, repos, followUp.patientId, encounterId, ctx)
  } catch {
    // The visit is saved either way (see above) — but counted, never silent: a rule engine that
    // quietly stops moving patients between states would otherwise go unnoticed for months.
    reportEvent('pathway.rules_failed')
  }

  if (!canWithOverrides(ctx.role, ctx.permissionOverrides, 'appointment:write')) {
    return finishEncounter(db, repos, encounterId, at, ctx, followUp.nextAppointmentDate)
  }

  // Prefer the appointment the screen named. A return from Ordonnances / the chart often loses
  // that id (open-patient with the encounter only) while the row still carries encounterId from
  // linkAppointmentToVisit — without this lookup, Terminer left the register on "En consultation".
  let sourceAppointmentId = followUp.sourceAppointmentId
  if (!sourceAppointmentId) {
    const linked = (await listPatientAppointments(db, repos, followUp.patientId)).find(
      (a) => a.encounterId === encounterId && (a.status === 'checked-in' || a.status === 'booked'),
    )
    sourceAppointmentId = linked?.id
  }

  let followUpPractitionerId = ctx.userId
  if (sourceAppointmentId) {
    const source = await repos.appointments.get(sourceAppointmentId)
    if (source?.practitionerId) followUpPractitionerId = source.practitionerId
    if (source?.status !== 'completed' || source.encounterId !== encounterId) {
      await updateAppointmentStatus(db, repos, sourceAppointmentId, 'completed', ctx, encounterId)
    }
  }

  if (followUp.nextAppointmentDate) {
    // One follow-up per visit: its id comes from the visit's, so finishing it again after a cut
    // finds the one already booked instead of booking a second.
    const id = await deterministicUuid(ctx.siteId, 'follow-up', encounterId)
    if (!(await repos.appointments.getIncludingDeleted(id))) {
      const scheduledStart = await resolveFollowUpScheduledStart(
        db,
        repos,
        followUpPractitionerId,
        followUp.nextAppointmentDate,
      )
      await createAppointment(
        db,
        repos,
        {
          id,
          patientId: followUp.patientId,
          programId: followUp.nextProgramId,
          scheduledStart,
          appointmentType: ENCOUNTER_FOLLOW_UP_TYPE,
          reason: followUp.nextReason,
          practitionerId: followUpPractitionerId,
        },
        ctx,
      )
    }
  }

  return finishEncounter(db, repos, encounterId, at, ctx, followUp.nextAppointmentDate)
}
