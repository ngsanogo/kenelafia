/**
 * Which acts an appointment still allows, from status and the workstation clock (pure).
 * Times are local wall-clock `YYYY-MM-DDTHH:mm:ss` (`appointmentSlot.ts`); `today` is `YYYY-MM-DD`.
 */
import { normalizeLocalDateTime } from '@kenelafia/api-contract'
import type { Appointment } from './entities'

type Act = Pick<Appointment, 'status' | 'scheduledStart'>

/** Still booked, and booked for today. */
export function mayCheckIn(appointment: Act, today: string): boolean {
  return (
    appointment.status === 'booked' &&
    normalizeLocalDateTime(appointment.scheduledStart).slice(0, 10) === today
  )
}

/** Still booked, and its scheduled start has come. */
export function mayMarkNoShow(appointment: Act, now: string): boolean {
  return (
    appointment.status === 'booked' &&
    normalizeLocalDateTime(appointment.scheduledStart) <= normalizeLocalDateTime(now)
  )
}
