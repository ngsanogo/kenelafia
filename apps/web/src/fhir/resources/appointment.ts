import type { Appointment, AppointmentStatus } from '@kenelafia/domain/entities'
import { EXTENSION, CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import type { FhirExtension, FhirResource } from './types'
import { meta, ref } from './common'

/** Internal appointment status → FHIR R4 `Appointment.status`. */
export function appointmentStatusToFhir(s: AppointmentStatus): string {
  switch (s) {
    case 'booked':
      return 'booked'
    case 'checked-in':
      return 'checked-in'
    case 'completed':
      return 'fulfilled'
    case 'cancelled':
      return 'cancelled'
    case 'no-show':
      return 'noshow'
  }
}

/**
 * Appointment → FHIR R4 `Appointment`. Programme → `serviceType`, patient (and practitioner, if any)
 * as participants, free-text reason as `reasonCode.text`.
 */
export function appointmentToFhir(a: Appointment): FhirResource {
  const ext: FhirExtension[] = [
    { url: EXTENSION.hlc, valueString: a.updatedAtHlc },
    { url: EXTENSION.siteId, valueString: a.siteId },
  ]
  if (a.deletedAt) ext.push({ url: EXTENSION.tombstone, valueDateTime: a.deletedAt })
  const participant: unknown[] = [{ actor: ref('Patient', a.patientId), status: 'accepted' }]
  if (a.practitionerId) {
    participant.push({ actor: ref('Practitioner', a.practitionerId), status: 'accepted' })
  }
  const res: FhirResource = {
    resourceType: 'Appointment',
    id: a.id,
    meta: meta(a),
    extension: ext,
    status: appointmentStatusToFhir(a.status),
    serviceType: [{ coding: [{ system: CODE_SYSTEM.program, code: a.programId }] }],
    start: a.scheduledStart,
    participant,
  }
  if (a.scheduledEnd) res.end = a.scheduledEnd
  if (a.reason) res.reasonCode = [{ text: a.reason }]
  // A recurring series is materialized as independent occurrences, each exported on its own, so no
  // recurrence template is emitted (R4 has none); the shared `seriesId` stays internal.
  if (a.cancelReason) res.cancelationReason = { text: a.cancelReason }
  return res
}
