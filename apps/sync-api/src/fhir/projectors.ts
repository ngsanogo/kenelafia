import type {
  AllergyIntolerance,
  Appointment,
  AppointmentStatus,
  Attachment,
  ClinicalReport,
  Condition,
  Encounter,
  Observation,
  ObservationValue,
  Patient,
  Prescription,
  Procedure,
} from '@kenelafia/domain/entities'
import type { CodeableConcept, Coding } from '@kenelafia/domain/coding'
import type { ValueType } from '@kenelafia/core/valueType'
import { FHIR_VALUE_KEY } from '@kenelafia/core/valueType'
import { CODE_SYSTEM, FHIR_BASE } from '@kenelafia/domain/fhir/namespace'
import {
  allergySummaryId,
  patientToFhir as sharedPatientToFhir,
} from '@kenelafia/domain/fhir/patientProjection'
import type { FhirResource } from './types.js'

/**
 * Server-side projections of stored entities into FHIR R4 resources.
 *
 * These do not assert the written profile (`docs/fhir/conformance-profile.md`): no `meta.profile`,
 * no sync extensions, fewer elements than the workstation's builders (`apps/web/src/fhir/`). They
 * use the same code systems and the same status vocabularies, so a code read here means what it
 * means in a workstation export.
 *
 * §7 — candidate mappings never leave from here. Every ICD-10, LOINC, CVX and ICHI code is a
 * candidate until a clinician signs the clinical content pack, and only a workstation export whose
 * signed pack is approved carries one (`mayDiscloseDiagnosisCodes`, verified on the workstation; the
 * server holds neither the pack nor its verdict). So the server emits no candidate coding at all: a
 * Condition carries its local code without `icd10`, and a stored CodeableConcept keeps only the
 * codings in a system this product owns ({@link ownedCodings}). The local code and label always
 * leave — care content is never amputated, only the classification waits.
 */

const ref = (resource: string, id: string) => ({ reference: `${resource}/${id}` })
const meta = (e: { version: number; updatedAt: string }) => ({
  versionId: String(e.version),
  lastUpdated: e.updatedAt,
})

/** HL7 systems the projections below build themselves — structural vocabularies, not mappings. */
const HL7 = {
  conditionClinical: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
  conditionVerification: 'http://terminology.hl7.org/CodeSystem/condition-ver-status',
  conditionCategory: 'http://terminology.hl7.org/CodeSystem/condition-category',
  allergyClinical: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
  allergyVerification: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification',
} as const

const OWNED_SYSTEMS = new Set<string>(Object.values(CODE_SYSTEM))

/**
 * Is this coding in a system the product owns — a local code system under its own namespace, or
 * one of the HL7 structural systems `CODE_SYSTEM` names (encounter class, participation type)?
 * Everything else (ICD-10, LOINC, CVX, ICHI, SNOMED CT) is a candidate mapping or absent by
 * decision, and the server never emits it (§7, see the header).
 */
export function isOwnedCoding(coding: Pick<Coding, 'system'>): boolean {
  return OWNED_SYSTEMS.has(coding.system) || coding.system.startsWith(`${FHIR_BASE}/`)
}

/** The codings of a stored CodeableConcept the server may emit (see {@link isOwnedCoding}). */
function ownedCodings(coding: readonly Coding[] | undefined): Coding[] {
  return (coding ?? []).filter(isOwnedCoding)
}

const concept = (c: CodeableConcept) => ({ coding: ownedCodings(c.coding), text: c.text })

export const patientToFhir = sharedPatientToFhir

function encounterToFhir(e: Encounter): FhirResource {
  return {
    resourceType: 'Encounter',
    id: e.id,
    meta: meta(e),
    status: e.status,
    // Every visit is ambulatory.
    class: { system: CODE_SYSTEM.actCode, code: 'AMB' },
    type: [concept(e.type)],
    subject: ref('Patient', e.patientId),
    period: { start: e.periodStart, end: e.periodEnd },
  }
}

function valueToFhir(valueType: ValueType, value: ObservationValue, code?: CodeableConcept) {
  if (valueType === 'code') {
    return {
      valueCodeableConcept: {
        coding: [{ system: CODE_SYSTEM.valueSet, code: String(value) }],
        text: code?.text,
      },
    }
  }
  if (valueType === 'quantity') return { valueQuantity: { value } }
  return { [FHIR_VALUE_KEY[valueType]]: value }
}

function observationToFhir(o: Observation): FhirResource {
  const res: FhirResource = {
    resourceType: 'Observation',
    id: o.id,
    meta: meta(o),
    status: o.status,
    code: concept(o.code),
    subject: ref('Patient', o.patientId),
    effectiveDateTime: o.effectiveDateTime,
  }
  if (o.value !== undefined) Object.assign(res, valueToFhir(o.valueType, o.value, o.code))
  return res
}

/** Curated problem → `Condition`. The candidate `icd10` annotation stays home (see the header). */
function conditionToFhir(c: Condition): FhirResource {
  const res: FhirResource = {
    resourceType: 'Condition',
    id: c.id,
    meta: meta(c),
    clinicalStatus: { coding: [{ system: HL7.conditionClinical, code: c.clinicalStatus }] },
    category: [
      {
        coding: [
          {
            system: HL7.conditionCategory,
            code: c.isPrimary ? 'encounter-diagnosis' : 'problem-list-item',
          },
        ],
      },
    ],
    code: { coding: [{ system: CODE_SYSTEM.local, code: c.code, display: c.label }], text: c.label },
    subject: ref('Patient', c.patientId),
    recordedDate: c.recordedAt,
  }
  if (c.verificationStatus) {
    res.verificationStatus = {
      coding: [{ system: HL7.conditionVerification, code: c.verificationStatus }],
    }
  }
  if (c.encounterId) res.encounter = ref('Encounter', c.encounterId)
  if (c.onsetDate) res.onsetDateTime = c.onsetDate
  if (c.abatementDate) res.abatementDateTime = c.abatementDate
  return res
}

function procedureToFhir(p: Procedure): FhirResource {
  const res: FhirResource = {
    resourceType: 'Procedure',
    id: p.id,
    meta: meta(p),
    status: p.status,
    category: { coding: [{ system: CODE_SYSTEM.procedureCategory, code: p.category }] },
    subject: ref('Patient', p.patientId),
    code: {
      coding: [{ system: CODE_SYSTEM.procedure, code: p.code, display: p.label }],
      text: p.label,
    },
    performedDateTime: p.performedAt,
  }
  if (p.bodySite) res.bodySite = [{ text: p.bodySite }]
  if (p.encounterId) res.encounter = ref('Encounter', p.encounterId)
  return res
}

function allergyToFhir(a: AllergyIntolerance): FhirResource {
  const res: FhirResource = {
    resourceType: 'AllergyIntolerance',
    id: a.id,
    meta: meta(a),
    clinicalStatus: { coding: [{ system: HL7.allergyClinical, code: a.clinicalStatus }] },
    verificationStatus: { coding: [{ system: HL7.allergyVerification, code: a.verificationStatus }] },
    type: 'allergy',
    // FHIR's list is closed and has no `other`: none is better than one a receiver refuses.
    ...(a.category === 'other' ? {} : { category: [a.category] }),
    code: {
      coding: [{ system: CODE_SYSTEM.allergen, code: a.allergenCode, display: a.allergenLabel }],
      text: a.allergenLabel,
    },
    patient: ref('Patient', a.patientId),
    recordedDate: a.recordedAt,
  }
  // How dangerous the allergy is, and what it did: the two facts a reader acts on.
  if (a.criticality) res.criticality = a.criticality
  if (a.reaction) {
    res.reaction = [{ manifestation: [{ text: a.reaction }], severity: a.reactionSeverity }]
  }
  if (a.encounterId) res.encounter = ref('Encounter', a.encounterId)
  return res
}

/**
 * The allergies the identity form holds as free text, as a resource of their own: an answer without
 * them would read as a patient who has none. Nobody has checked the text against the coded list,
 * hence `unconfirmed` and no coding. It leaves even when it repeats a coded entry: saying an allergy
 * twice costs less than losing one.
 */
function allergySummaryToFhir(p: Patient): FhirResource[] {
  const summary = p.allergiesSummary?.trim()
  if (!summary) return []
  return [
    {
      resourceType: 'AllergyIntolerance',
      id: allergySummaryId(p.id),
      meta: meta(p),
      clinicalStatus: { coding: [{ system: HL7.allergyClinical, code: 'active' }] },
      verificationStatus: { coding: [{ system: HL7.allergyVerification, code: 'unconfirmed' }] },
      code: { text: summary },
      patient: ref('Patient', p.id),
    },
  ]
}

function medicationRequestId(prescriptionId: string, lineIndex: number) {
  return `${prescriptionId}-${lineIndex}`
}

/** `<prescription uuid>-<line index>` → its parts, or null when the id has another shape. */
export function parseMedicationRequestId(
  resourceId: string,
): { prescriptionId: string; lineIndex: number } | null {
  const m = /^(.+)-(\d+)$/.exec(resourceId)
  return m ? { prescriptionId: m[1], lineIndex: Number(m[2]) } : null
}

/**
 * What one entity's projection needs to know about its neighbours. A revision replaces a
 * prescription while the stored original stays `active` on purpose — the chain lives on
 * the successor — so only a caller that has read the patient's prescriptions can say it is replaced.
 */
export interface FhirProjectionContext {
  /** Ids of prescriptions some revision names in `supersedes`. */
  supersededPrescriptionIds?: ReadonlySet<string>
}

function prescriptionToFhir(p: Prescription, ctx: FhirProjectionContext): FhirResource[] {
  // FHIR `stopped`: "actions implied by the prescription are to be permanently halted" — without it
  // a receiver would hold two running orders for one treatment (the workstation builder does the same).
  const status =
    p.status === 'active' && ctx.supersededPrescriptionIds?.has(p.id) === true ? 'stopped' : p.status
  return p.lines.map((line, i) => {
    const res: FhirResource = {
      resourceType: 'MedicationRequest',
      id: medicationRequestId(p.id, i),
      meta: meta(p),
      status,
      intent: 'order',
      subject: ref('Patient', p.patientId),
      authoredOn: p.prescribedAt,
      requester: ref('Practitioner', p.prescriberId),
      dosageInstruction: [{ text: line.dosage }],
      medicationCodeableConcept: line.code
        ? {
            coding: [
              { system: CODE_SYSTEM.medication, code: line.code, display: line.dci ?? line.label },
            ],
            text: line.label,
          }
        : { text: line.label },
    }
    if (p.encounterId) res.encounter = ref('Encounter', p.encounterId)
    if (p.supersedes)
      res.priorPrescription = ref('MedicationRequest', medicationRequestId(p.supersedes, 0))
    return res
  })
}

export function appointmentIncludedInFhirExport(a: Appointment) {
  if (a.deletedAt) return false
  return (a.status === 'completed' || a.status === 'checked-in') && Boolean(a.encounterId)
}

/** Internal appointment status → FHIR R4 `Appointment.status` (the workstation's mapping). */
const APPOINTMENT_STATUS: Record<AppointmentStatus, string> = {
  booked: 'booked',
  'checked-in': 'checked-in',
  completed: 'fulfilled',
  cancelled: 'cancelled',
  'no-show': 'noshow',
}

function appointmentToFhir(a: Appointment): FhirResource {
  const participant = [{ actor: ref('Patient', a.patientId), status: 'accepted' }]
  if (a.practitionerId) {
    participant.push({ actor: ref('Practitioner', a.practitionerId), status: 'accepted' })
  }
  const res: FhirResource = {
    resourceType: 'Appointment',
    id: a.id,
    meta: meta(a),
    status: APPOINTMENT_STATUS[a.status],
    start: a.scheduledStart,
    participant,
  }
  if (a.scheduledEnd) res.end = a.scheduledEnd
  return res
}

export function documentReferenceId(kind: 'ClinicalReport' | 'Attachment', entityId: string) {
  return kind === 'ClinicalReport' ? `cr-${entityId}` : `att-${entityId}`
}

export function parseDocumentReferenceId(
  resourceId: string,
): { kind: 'ClinicalReport' | 'Attachment'; entityId: string } | null {
  if (resourceId.startsWith('cr-')) return { kind: 'ClinicalReport', entityId: resourceId.slice(3) }
  if (resourceId.startsWith('att-')) return { kind: 'Attachment', entityId: resourceId.slice(4) }
  return null
}

function clinicalReportToFhir(r: ClinicalReport): FhirResource {
  return {
    resourceType: 'DocumentReference',
    id: documentReferenceId('ClinicalReport', r.id),
    meta: meta(r),
    status: 'current',
    // An unsigned draft is `preliminary`; a signed report that replaces another is `amended`.
    docStatus: r.status !== 'final' ? 'preliminary' : r.supersedes ? 'amended' : 'final',
    subject: ref('Patient', r.patientId),
    content: [
      {
        attachment: {
          contentType: 'text/plain',
          data: Buffer.from(r.narrative, 'utf8').toString('base64'),
        },
      },
    ],
  }
}

function attachmentToFhir(a: Attachment): FhirResource {
  return {
    resourceType: 'DocumentReference',
    id: documentReferenceId('Attachment', a.id),
    meta: meta(a),
    status: 'current',
    subject: ref('Patient', a.patientId),
    content: [{ attachment: { contentType: a.contentType } }],
  }
}

export function projectEntityToFhir(
  entityType: string,
  payload: Record<string, unknown>,
  ctx: FhirProjectionContext = {},
): FhirResource[] {
  switch (entityType) {
    case 'Patient': {
      const p = payload as unknown as Patient
      return [patientToFhir(p), ...allergySummaryToFhir(p)]
    }
    case 'Encounter':
      return [encounterToFhir(payload as unknown as Encounter)]
    case 'Observation':
      return [observationToFhir(payload as unknown as Observation)]
    case 'Condition':
      return [conditionToFhir(payload as unknown as Condition)]
    case 'Procedure':
      return [procedureToFhir(payload as unknown as Procedure)]
    case 'AllergyIntolerance':
      return [allergyToFhir(payload as unknown as AllergyIntolerance)]
    case 'Prescription':
      return prescriptionToFhir(payload as unknown as Prescription, ctx)
    case 'Appointment': {
      const a = payload as unknown as Appointment
      return appointmentIncludedInFhirExport(a) ? [appointmentToFhir(a)] : []
    }
    case 'ClinicalReport':
      return [clinicalReportToFhir(payload as unknown as ClinicalReport)]
    case 'Attachment':
      return [attachmentToFhir(payload as unknown as Attachment)]
    default:
      return []
  }
}
