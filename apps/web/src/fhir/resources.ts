/**
 * PURE FHIR R4 builders — FHIR is a BOUNDARY format, NEVER storage (the compact internal model
 * remains source of truth). Resources are built at export/sync time via these functions; project-defined
 * extensions carry our metadata (HLC, LMP, tombstone) under FIXED URIs (cf. fhir/namespace). The
 * atomic unit is the transaction BUNDLE "1 visit = 1 bundle"; STABLE client UUIDs avoid placeholder
 * resolution.
 */

export type { FhirResource, FhirBundle } from './resources/types'
export {
  patientToFhir,
  motherRelatedPersonToFhir,
  pregnancyToFhir,
  encounterToFhir,
  observationToFhir,
  procedureToFhir,
  deliveryToFhir,
} from './resources/clinical'
export {
  prescriptionStatusToFhir,
  medicationRequestId,
  prescriptionToFhir,
  medicationDispenseToFhir,
  medicationStatementToFhir,
} from './resources/medication'
export { consentToFhir } from './resources/consent'
export { valueToFhir, fhirToValue } from './resources/value'
export { clinicalReportToFhir, attachmentToFhir } from './resources/documents'
export { appointmentStatusToFhir, appointmentToFhir } from './resources/appointment'
export { coverageToFhir, invoiceToFhir } from './resources/billing'
export { formDefinitionToFhir, formResponseToFhir } from './resources/forms'
export { buildEncounterBundle, buildPatientBundle } from './resources/bundles'
