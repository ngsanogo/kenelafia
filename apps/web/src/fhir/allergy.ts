import type { AllergyIntolerance } from '@kenelafia/domain/entities'
import { CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'

interface FhirReference {
  reference: string
}
interface FhirResource {
  resourceType: string
  id: string
  [key: string]: unknown
}

const ref = (resource: string, id: string): FhirReference => ({ reference: `${resource}/${id}` })

/** FHIR R4 `AllergyIntolerance.clinicalStatus` from our lifecycle. */
function allergyClinicalStatusToFhir(
  s: AllergyIntolerance['clinicalStatus'],
): 'active' | 'inactive' | 'resolved' {
  return s
}

/**
 * The allergy the record holds only as free text, on the identity form, as a resource of its own:
 * left out, a receiver would read the record as having none. Nobody has checked it against the
 * coded list, hence `unconfirmed` and no coding. The id is derived from the patient's, so that a
 * second export replaces the first.
 */
export function allergySummaryToFhir(patientId: string, summary: string): FhirResource {
  return {
    resourceType: 'AllergyIntolerance',
    id: `${patientId}-allergy-summary`,
    clinicalStatus: {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
          code: 'active',
        },
      ],
    },
    verificationStatus: {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification',
          code: 'unconfirmed',
        },
      ],
    },
    code: { text: summary },
    patient: ref('Patient', patientId),
  }
}

/** AllergyIntolerance → FHIR R4 resource (export frontier). */
export function allergyToFhir(a: AllergyIntolerance): FhirResource {
  return {
    resourceType: 'AllergyIntolerance',
    id: a.id,
    meta: { versionId: String(a.version), lastUpdated: a.updatedAt },
    clinicalStatus: {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
          code: allergyClinicalStatusToFhir(a.clinicalStatus),
        },
      ],
    },
    verificationStatus: {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification',
          code: a.verificationStatus,
        },
      ],
    },
    type: 'allergy',
    // FHIR's list is closed and has no `other`: none is better than one a receiver refuses.
    ...(a.category === 'other' ? {} : { category: [a.category] }),
    criticality: a.criticality,
    code: {
      coding: [{ system: CODE_SYSTEM.allergen, code: a.allergenCode, display: a.allergenLabel }],
      text: a.allergenLabel,
    },
    patient: ref('Patient', a.patientId),
    recordedDate: a.recordedAt,
    recorder: ref('Practitioner', a.recordedBy),
    onsetDateTime: a.onsetDate,
    note: a.notes ? [{ text: a.notes }] : undefined,
    reaction: a.reaction
      ? [
          {
            manifestation: [{ text: a.reaction }],
            severity: a.reactionSeverity,
          },
        ]
      : undefined,
  }
}
