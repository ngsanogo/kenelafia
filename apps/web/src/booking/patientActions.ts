/**
 * Apply patient cancel/move requests the server cannot write on sealed appointments.
 * First writable workstation claims, applies locally (idempotent), reports outcome.
 * Offline or refused → no-op; requests wait on the server.
 */
import type { PatientAction, PatientActionRejection } from '@kenelafia/api-contract'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { createSyncFetch } from '@/sync/config'
import { cancelAppointment, rescheduleAppointment } from '@/repo/appointments'
import { PractitionerUnavailableError } from '@/repo/practitionerUnavailability'
import { S } from '@/i18n'

export interface AppliedChanges {
  applied: PatientAction[]
  rejected: PatientAction[]
}

function isAction(value: unknown): value is PatientAction {
  if (!value || typeof value !== 'object') return false
  const row = value as PatientAction
  return (
    typeof row.id === 'string' &&
    typeof row.appointmentId === 'string' &&
    (row.kind === 'cancel' ||
      (row.kind === 'move' && typeof row.start === 'string' && typeof row.end === 'string'))
  )
}

/** `null` when applied, else why not. */
async function applyLocally(
  rt: AppRuntime,
  session: Session,
  action: PatientAction,
): Promise<PatientActionRejection | null> {
  const appointment = await rt.repos.appointments.get(action.appointmentId)
  if (!appointment) return 'not_found'
  if (action.kind === 'cancel') {
    if (appointment.status === 'cancelled') return null
    if (appointment.status !== 'booked') return 'not_booked'
    await cancelAppointment(rt.db, rt.repos, appointment.id, session.ctx, S.booking.cancelledByPatient)
    return null
  }
  if (appointment.status === 'booked' && appointment.scheduledStart === action.start) return null
  if (appointment.status !== 'booked') return 'not_booked'
  try {
    await rescheduleAppointment(
      rt.db,
      rt.repos,
      appointment.id,
      {
        scheduledStart: action.start,
        scheduledEnd: action.end,
        ...(action.practitionerId ? { practitionerId: action.practitionerId } : {}),
      },
      session.ctx,
    )
    return null
  } catch (err) {
    if (err instanceof PractitionerUnavailableError) return 'unavailable'
    throw err
  }
}

export async function applyPatientActions(
  rt: AppRuntime,
  session: Session,
  siteId: string,
): Promise<AppliedChanges> {
  const done: AppliedChanges = { applied: [], rejected: [] }
  const fetchFn = createSyncFetch({ siteId })
  let rows: unknown[]
  try {
    const res = await fetchFn('/api/v1/facility/patient-actions')
    if (!res.ok) return done
    rows = ((await res.json()) as { actions?: unknown[] }).actions ?? []
  } catch {
    return done
  }
  for (const action of rows.filter(isAction)) {
    const post = (step: string, body?: unknown) =>
      fetchFn(`/api/v1/facility/patient-actions/${action.id}/${step}`, {
        method: 'POST',
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      })
    try {
      const claim = await post('claim')
      if (!claim.ok) continue
      const rejection = await applyLocally(rt, session, action)
      if (rejection) {
        await post('rejected', { reason: rejection })
        done.rejected.push(action)
      } else {
        await post('applied')
        done.applied.push(action)
      }
    } catch {
      // Claim lapses in two minutes; next pass retries.
    }
  }
  return done
}
