/**
 * Turn a patient's online booking into an appointment the agenda already understands.
 *
 * The desk chooses the chart. A new patient is created only when nobody matches, or when the desk
 * says this is a different person; a shared phone never merges two people by itself. The ids of
 * what this writes are derived from the booking, so a desk that crashed half-way and attaches the
 * booking again finds what it already wrote instead of writing it twice.
 */
import type { StaffBooking } from '@kenelafia/api-contract'
import { DEFAULT_APPOINTMENT_TYPE_ID } from '@kenelafia/domain/appointmentType'
import type { AdministrativeGender, VisitMotive } from '@kenelafia/domain/entities'
import { deterministicUuid } from '@/core/ids'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { createAppointment } from '@/repo/appointments'
import { listPatientConsents, recordConsent } from '@/repo/consent'
import { resolveMerged } from '@/repo/patients'
import { activeUnavailabilityRows, assertPractitionerAvailable } from '@/repo/practitionerUnavailability'
import { motiveProgramId } from '@/repo/visitMotives'
import { latestConsentPerPurpose } from '@kenelafia/domain/consent'
import { S } from '@/i18n'

/** The appointment a booking becomes: the same id on every workstation that attaches it. */
export function bookingAppointmentId(bookingId: string): Promise<string> {
  return deterministicUuid('online-booking', 'appointment', bookingId)
}

function bookingPatientId(bookingId: string): Promise<string> {
  return deterministicUuid('online-booking', 'patient', bookingId)
}

/** The chart a booking goes to: one the desk picked, or a new one with what the desk completed. */
export type BookingChart =
  | { kind: 'existing'; patientId: string }
  | { kind: 'new'; birthDate: string; gender: AdministrativeGender }

export async function materializeBooking(
  rt: AppRuntime,
  session: Session,
  booking: StaffBooking,
  chart: BookingChart,
  motives: readonly VisitMotive[],
): Promise<{ appointmentId: string }> {
  const appointmentId = await bookingAppointmentId(booking.id)
  if (await rt.repos.appointments.get(appointmentId)) return { appointmentId }

  // The agenda refuses an appointment inside a declared leave, and the leave may postdate the
  // booking. Checked before anything is written: refused after the chart, the attach left a chart
  // with no appointment.
  assertPractitionerAvailable(
    booking.practitionerId,
    booking.start,
    booking.end,
    await activeUnavailabilityRows(rt.db, booking.practitionerId),
  )

  let patientId: string
  if (chart.kind === 'existing') {
    patientId = chart.patientId
  } else {
    const id = await bookingPatientId(booking.id)
    const chartRow =
      (await resolveMerged(rt.repos, id)) ??
      (await rt.repos.patients.create(
        {
          id,
          family: booking.identity.family,
          given: [booking.identity.given],
          gender: chart.gender,
          birthDate: chart.birthDate,
          birthDatePrecision: 'day',
          birthDateEstimated: false,
          phone: booking.identity.phone,
        },
        session.ctx,
      ))
    // Search reads the in-memory index, not the store: without this the patient now in the waiting
    // room answered "no chart" to the desk until the next sign-in.
    rt.patientIndex.apply(chartRow)
    patientId = chartRow.id
  }

  // The patient asked online for text reminders: the chart records it as their consent, which is
  // what the server reads to remind them of this visit and the next ones.
  if (booking.smsReminders) {
    const current = latestConsentPerPurpose(await listPatientConsents(rt.db, rt.repos, patientId)).get(
      'sms-reminders',
    )
    if (current?.decision !== 'permit') {
      await recordConsent(
        rt.db,
        rt.repos,
        { patientId, purpose: 'sms-reminders', decision: 'permit', note: S.booking.smsConsentNote },
        session.ctx,
      )
    }
  }

  const motive = motives.find((m) => m.id === booking.motiveId)
  await createAppointment(
    rt.db,
    rt.repos,
    {
      id: appointmentId,
      patientId,
      practitionerId: booking.practitionerId,
      programId: motiveProgramId(motive),
      appointmentType: motive?.legacyTypeId ?? DEFAULT_APPOINTMENT_TYPE_ID,
      ...(motive ? { motiveId: motive.id } : {}),
      origin: 'online',
      scheduledStart: booking.start,
      scheduledEnd: booking.end,
      reason: booking.identity.reason || motive?.label || S.booking.defaultReason,
      notes: `online:${booking.confirmationCode}`,
    },
    session.ctx,
  )
  return { appointmentId }
}
