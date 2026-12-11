import type { AllergyIntolerance } from '@kenelafia/domain/entities'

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
    category: [a.category],
    criticality: a.criticality,
    code: { text: a.allergenLabel },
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
