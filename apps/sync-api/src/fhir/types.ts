import type { EntityKind, ModuleId } from '@kenelafia/api-contract'

export interface FhirResource {
  resourceType: string
  id: string
  meta?: { versionId?: string; lastUpdated?: string }
  extension?: FhirExtension[]
  [key: string]: unknown
}
interface FhirExtension {
  url: string
  valueString?: string
  valueDateTime?: string
  valueReference?: { reference: string }
}
export const FHIR_READ_RESOURCE_TYPES = [
  'Patient',
  'Encounter',
  'Observation',
  'Condition',
  'Procedure',
  'AllergyIntolerance',
  'MedicationRequest',
  'Appointment',
  'DocumentReference',
] as const
export type FhirReadResourceType = (typeof FHIR_READ_RESOURCE_TYPES)[number]
export function isFhirReadResourceType(value: string): value is FhirReadResourceType {
  return (FHIR_READ_RESOURCE_TYPES as readonly string[]).includes(value)
}

/** Entity kinds each FHIR resource type is projected from. */
export const FHIR_SOURCE_KINDS: Record<FhirReadResourceType, readonly EntityKind[]> = {
  Patient: ['Patient'],
  Encounter: ['Encounter'],
  Observation: ['Observation'],
  Condition: ['Condition'],
  Procedure: ['Procedure'],
  // The identity form holds allergies too, as free text.
  AllergyIntolerance: ['Patient', 'AllergyIntolerance'],
  MedicationRequest: ['Prescription'],
  Appointment: ['Appointment'],
  DocumentReference: ['ClinicalReport', 'Attachment'],
}

/** The module that must be on for this type to leave the facility. */
export const FHIR_RESOURCE_MODULE: Record<FhirReadResourceType, ModuleId> = {
  Patient: 'patients',
  Encounter: 'record',
  Observation: 'record',
  Condition: 'record',
  Procedure: 'record',
  AllergyIntolerance: 'record',
  MedicationRequest: 'prescription',
  Appointment: 'agenda',
  DocumentReference: 'record',
}

/** Export order: Patient first, then compartment kinds. */
export const FHIR_EXPORT_KINDS: readonly EntityKind[] = [
  ...new Set(FHIR_READ_RESOURCE_TYPES.flatMap((type) => FHIR_SOURCE_KINDS[type])),
]

/**
 * Patient-naming search params per type (FHIR R4). Refused in URLs — patient search is POST body.
 */
export const FHIR_PATIENT_SEARCH_PARAMS: Record<FhirReadResourceType, readonly string[]> = {
  Patient: ['_id'],
  Encounter: ['patient', 'subject'],
  Observation: ['patient', 'subject'],
  Condition: ['patient', 'subject'],
  Procedure: ['patient', 'subject'],
  AllergyIntolerance: ['patient'],
  MedicationRequest: ['patient', 'subject'],
  Appointment: ['patient'],
  DocumentReference: ['patient', 'subject'],
}
