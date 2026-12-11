/**
 * Appointment display labels — i18n resolution for the pure scheduling catalogs in
 * `@kenelafia/domain/appointmentType` and the appointment status codes.
 * `appointmentLabels.test.ts` pins the parity: every catalog id must resolve to a real label,
 * so adding a type to the domain catalog without a label here goes red, not blank.
 */
import { S } from '@/i18n'

/** i18n key under `S.appointmentType` for each catalog id (ids are kebab-case, keys camelCase). */
const APPOINTMENT_TYPE_LABEL_KEYS: Record<string, keyof typeof S.appointmentType> = {
  consultation: 'consultation',
  'follow-up': 'followUp',
  procedure: 'procedure',
  counseling: 'counseling',
  prevention: 'prevention',
  extended: 'extended',
}

/**
 * Display label for a type id: the i18n label, or the raw id when unknown (a legacy or future type
 * still shows SOMETHING rather than vanishing). Empty string for no type.
 */
export function appointmentTypeLabel(id: string | undefined): string {
  if (id == null || id === '') return ''
  const key = APPOINTMENT_TYPE_LABEL_KEYS[id]
  return key ? S.appointmentType[key] : id
}

/** Display label for an appointment status code; unknown/legacy codes fall back to the raw code. */
export function appointmentStatusLabel(status: string): string {
  const map: Record<string, string> = {
    booked: S.appointment.statusBooked,
    'checked-in': S.appointment.statusCheckedIn,
    completed: S.appointment.statusCompleted,
    cancelled: S.appointment.statusCancelled,
    'no-show': S.appointment.statusNoShow,
  }
  return map[status] ?? status
}
