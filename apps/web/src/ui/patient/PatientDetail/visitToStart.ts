import { normalizeLocalDateTime } from '@kenelafia/api-contract'
import type { Appointment } from '@kenelafia/domain/entities'
import type { ProgramDef, ProgramId } from '@kenelafia/domain/programs'

/** What the chart's "Start the visit" opens. */
export type VisitToStart =
  | { kind: 'appointment'; appointment: Appointment; programId: ProgramId }
  | { kind: 'program'; programId: ProgramId }

/**
 * The note a clinician came to write, so the chart's main button opens it instead of a list:
 *  1. this patient's appointment of today still to be seen, the clinician's own first, then the
 *     earliest: its programme is the one its reason booked;
 *  2. without one, the general consultation;
 *  3. where the facility does not offer it to this patient, the only programme there is.
 * Nothing when none applies. Another programme is always the chart's second choice, never this one.
 */
export function visitToStart(input: {
  /** Local day, `YYYY-MM-DD`. */
  today: string
  appointments: readonly Appointment[]
  /** The facility's programmes this patient can be offered (sex, age). */
  programs: readonly ProgramDef[]
  hasPregnancy: boolean
  userId: string
}): VisitToStart | null {
  const startable = input.programs.filter((p) => !p.requiresPregnancy || input.hasPregnancy)
  const offered = new Set<string>(startable.map((p) => p.id))

  const mine = (a: Appointment) => (a.practitionerId === input.userId ? 0 : 1)
  const due = input.appointments
    .filter(
      (a) =>
        (a.status === 'booked' || a.status === 'checked-in') &&
        normalizeLocalDateTime(a.scheduledStart).slice(0, 10) === input.today &&
        offered.has(a.programId),
    )
    .sort((a, b) => mine(a) - mine(b) || a.scheduledStart.localeCompare(b.scheduledStart))
  const appointment = due[0]
  if (appointment) {
    return { kind: 'appointment', appointment, programId: appointment.programId as ProgramId }
  }

  if (offered.has('general-medicine')) return { kind: 'program', programId: 'general-medicine' }
  const only = startable.length === 1 ? startable[0] : undefined
  return only ? { kind: 'program', programId: only.id } : null
}
