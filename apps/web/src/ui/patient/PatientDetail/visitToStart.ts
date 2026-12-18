import { normalizeLocalDateTime, type Role } from '@kenelafia/api-contract'
import type { Appointment } from '@kenelafia/domain/entities'
import type { ProgramDef, ProgramId } from '@kenelafia/domain/programs'

/** What the chart's "Start the visit" opens. */
export type VisitToStart =
  | { kind: 'appointment'; appointment: Appointment; programId: ProgramId }
  | { kind: 'program'; programId: ProgramId }

/** A programme a role starts when the patient has no appointment today. */
const ROLE_PROGRAM: Partial<Record<Role, ProgramId>> = { Midwife: 'cpn', Nurse: 'vitals' }

/**
 * The visit a clinician most likely came to start, so the chart's main button opens the note
 * instead of a list of programmes:
 *  1. this patient's appointment of today still to be seen, the clinician's own first, then the
 *     earliest: its programme is what the desk booked;
 *  2. without one, the role's own programme (antenatal care for a midwife when a pregnancy is in
 *     progress, vital signs for a nurse);
 *  3. a child's consultation where the facility offers it to this patient, else the general one;
 *  4. the only programme this patient can be offered.
 * Nothing when none applies: the programmes stay on the chart, to choose from.
 */
export function visitToStart(input: {
  /** Local day, `YYYY-MM-DD`. */
  today: string
  appointments: readonly Appointment[]
  /** The facility's programmes this patient can be offered (sex, age). */
  programs: readonly ProgramDef[]
  hasPregnancy: boolean
  userId: string
  role: Role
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

  const own = ROLE_PROGRAM[input.role]
  if (own && offered.has(own)) return { kind: 'program', programId: own }
  for (const id of ['pediatrics', 'general-medicine'] as const) {
    if (offered.has(id)) return { kind: 'program', programId: id }
  }
  const only = startable.length === 1 ? startable[0] : undefined
  return only ? { kind: 'program', programId: only.id } : null
}
