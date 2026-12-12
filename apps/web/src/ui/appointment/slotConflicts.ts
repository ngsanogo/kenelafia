import type { AppRuntime } from '@/app/runtime'
import { listSlotConflicts, listResourceConflicts } from '@/repo/appointments'
import { addMinutes, normalizeLocalDateTime, type StaffBooking } from '@kenelafia/api-contract'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { getProgram } from '@/clinical/catalog'
import { resolveMerged } from '@/repo/patients'
import { bookingPatientName, pendingConflicts } from '@/booking/pendingBookings'
import { S } from '@/i18n'
import type { SlotConflictView } from './BookAppointmentModal'

/**
 * Practitioner + resource appointments overlapping a target slot, resolved to display-ready views
 * (patient name, program label, room-busy prefix), and the online bookings still waiting for a chart
 * on that clinician's slot — they hold it as surely as an appointment does. SSOT shared by
 * every "book an appointment" entry point (patient dossier, agenda) so the conflict text and dedup
 * rule never drift.
 *
 * Warn, never block — over-booking is legitimate practice; the caller only surfaces this.
 */
export async function slotConflictViews(
  rt: AppRuntime,
  date: string,
  time: string,
  practitionerId: string,
  durationMinutes: number,
  resourceId: string | undefined,
  opts: {
    /** Appointment being rescheduled — excluded so it never clashes with its own (unchanged) slot. */
    excludeAppointmentId?: string
    /** The server's online bookings still waiting for a chart (`usePendingBookings`). */
    pending?: readonly StaffBooking[]
  } = {},
): Promise<SlotConflictView[]> {
  const { excludeAppointmentId, pending = [] } = opts
  const start = `${date}T${time}:00`
  const end = addMinutes(start, durationMinutes)
  const [practConflicts, resourceConflicts] = await Promise.all([
    listSlotConflicts(rt.db, rt.repos, { practitionerId, start, end, excludeAppointmentId }),
    listResourceConflicts(rt.db, rt.repos, {
      practitionerId,
      start,
      end,
      resourceId,
      excludeAppointmentId,
    }),
  ])
  // Merge both axes, dedup by appointment id (a clash may be both same practitioner AND same room);
  // a room-only clash is prefixed so the caregiver sees WHY it conflicts.
  const byId = new Map<string, { appt: (typeof practConflicts)[number]; roomOnly: boolean }>()
  for (const c of practConflicts) byId.set(c.id, { appt: c, roomOnly: false })
  for (const c of resourceConflicts) if (!byId.has(c.id)) byId.set(c.id, { appt: c, roomOnly: true })
  const views = await Promise.all(
    [...byId.values()].map(async ({ appt, roomOnly }) => {
      // Repository hydrate + read guard — never `db.patients.get`. Patient clearKeys are only
      // `readableId`/`mergedInto`: a raw Dexie row has no family/given, so
      // `formatPatientName` would return '' and the warning would show a blank name on any
      // sealed database. Demo/cleartext fixtures hide that defect.
      const other = await resolveMerged(rt.repos, appt.patientId)
      const name = other ? formatPatientName(other) : ''
      // Never surface a blank label when a patient row exists but names did not hydrate.
      const who = name || S.appointment.conflictUnknownPatient
      const program = getProgram(appt.programId)
      const base = program ? `${who} — ${program.frLabel}` : who
      return {
        time: normalizeLocalDateTime(appt.scheduledStart).slice(11, 16),
        label: roomOnly ? `${S.appointment.roomBusy} · ${base}` : base,
      }
    }),
  )
  for (const booking of pendingConflicts(pending, practitionerId, start, end)) {
    views.push({
      time: booking.start.slice(11, 16),
      label: `${bookingPatientName(booking.identity)} — ${S.booking.pendingRow}`,
    })
  }
  return views.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
}
