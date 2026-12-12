import type {
  AllergyIntolerance,
  Condition,
  Immunization,
  MedicationStatement,
  Patient,
  Pregnancy,
  Prescription,
} from '@kenelafia/domain/entities'
import {
  EXTERNAL_SYSTEM,
  HL7_NAME,
  IG_PROFILE_NAME,
  igProfileUri,
} from '@kenelafia/domain/fhir/namespace'
import { isPrescribableLine } from '@kenelafia/domain/prescription'
import { recordedCalendarDay as day } from '@/core/clock'
import { newUuid } from '@/core/ids'
import { fmt, type Strings } from '@/i18n'
import { unlistedAllergySummary } from '@/clinical/allergySummary'
import { allergySummaryToFhir, allergyToFhir } from './allergy'
import { conditionToFhir, immunizationToFhir, patientToFhir } from './resources/clinical'
import { medicationStatementToFhir, prescriptionToFhir } from './resources/medication'
import type {
  FhirCodeableConcept,
  FhirProjectionOptions,
  FhirReference,
  FhirResource,
} from './resources/types'

/**
 * The International Patient Summary (HL7 IPS 2.0, FHIR R4): the few facts a clinician who does not
 * know the person needs first, as a FHIR document another facility's software can read.
 *
 * A document, not a transaction: it says what is known at one instant and asks nobody to write it
 * into a store. So nothing of ours that only means something here is left in it (clocks, devices,
 * visit and staff references), and every reference it keeps resolves inside it.
 *
 * Each of the three sections IPS requires carries its entries or says why it has none. The record
 * does not hold « asked, and there is none », so an empty list is never sent as « no known allergy ».
 */

type Texts = Strings['patientSummaryDocument']

export interface PatientSummaryInput {
  patient: Patient
  facility: { id: string; name: string }
  /** The curated list: active problems, then those resolved. */
  activeProblems: readonly Condition[]
  pastProblems: readonly Condition[]
  activeAllergies: readonly AllergyIntolerance[]
  /** Prescriptions whose course still runs (`listPatientCurrentPrescriptions`). */
  currentPrescriptions: readonly Prescription[]
  /** Treatments taken outside the facility's prescriptions, still taken. */
  externalTreatments: readonly MedicationStatement[]
  /** The ongoing pregnancy, if there is one. */
  pregnancy?: Pregnancy
  /** Doses given. */
  immunizations: readonly Immunization[]
  /** The instant the summary speaks for (ISO 8601, with its zone). */
  at: string
  /** Language of the narrative, and its texts. */
  language: string
  texts: Texts
}

interface SummarySection {
  title: string
  code: FhirCodeableConcept
  text: { status: 'generated'; div: string }
  entry?: FhirReference[]
  emptyReason?: FhirCodeableConcept
}

export interface FhirDocument {
  resourceType: 'Bundle'
  type: 'document'
  language: string
  meta: { profile: string[] }
  identifier: { system: string; value: string }
  timestamp: string
  entry: { fullUrl: string; resource: FhirResource }[]
}

/** LOINC codes of the document and of its sections, fixed by the IPS profile: document classes. */
const LOINC = {
  summary: '60591-5',
  problems: '11450-4',
  pastProblems: '11348-0',
  allergies: '48765-2',
  medications: '10160-0',
  pregnancy: '10162-6',
  immunizations: '11369-6',
} as const

/** What a projection says that only means something in our store, or points outside the document. */
const LOCAL_ONLY = [
  'meta',
  'extension',
  'encounter',
  'context',
  'requester',
  'recorder',
  'performer',
  'priorPrescription',
] as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const narrative = (body: string): SummarySection['text'] => ({
  status: 'generated',
  div: `<div xmlns="http://www.w3.org/1999/xhtml">${body}</div>`,
})

const loinc = (code: string): FhirCodeableConcept => ({
  coding: [{ system: EXTERNAL_SYSTEM.loinc, code }],
})

/** One fact of a section: its sentence for a person, its resource for a machine. */
interface Fact {
  line: string
  resource: FhirResource
}

export function buildPatientSummary(
  input: PatientSummaryInput,
  opts?: FhirProjectionOptions,
): FhirDocument {
  const { patient, facility, texts } = input
  const entries: FhirDocument['entry'] = []
  /** Adds a resource to the document and says how to point at it. */
  const add = (resource: FhirResource): FhirReference => {
    const fullUrl = `urn:uuid:${UUID.test(resource.id) ? resource.id : newUuid()}`
    entries.push({ fullUrl, resource })
    return { reference: fullUrl }
  }

  const subject = add(withoutLocal(patientToFhir(patient)))
  const author = add({ resourceType: 'Organization', id: facility.id, name: facility.name })

  const section = (title: string, code: string, facts: readonly Fact[]): SummarySection => ({
    title,
    code: loinc(code),
    text: narrative(`<ul>${facts.map((f) => `<li>${escapeXml(f.line)}</li>`).join('')}</ul>`),
    entry: facts.map((f) => add(about(subject, withoutLocal(f.resource)))),
  })
  /** A section the profile requires: without a fact, it says that nothing is recorded. */
  const required = (
    title: string,
    code: string,
    facts: readonly Fact[],
    nothing: string,
  ): SummarySection =>
    facts.length > 0
      ? section(title, code, facts)
      : {
          title,
          code: loinc(code),
          text: narrative(`<p>${escapeXml(nothing)}</p>`),
          emptyReason: {
            coding: [
              {
                system: HL7_NAME.listEmptyReason,
                code: 'unavailable',
              },
            ],
            text: nothing,
          },
        }
  /** A section the profile leaves optional: absent when there is nothing to say. */
  const optional = (title: string, code: string, facts: readonly Fact[]): SummarySection[] =>
    facts.length > 0 ? [section(title, code, facts)] : []

  const sections: SummarySection[] = [
    required(
      texts.allergies,
      LOINC.allergies,
      allergyFacts(patient, input.activeAllergies, texts),
      texts.noAllergy,
    ),
    required(
      texts.medications,
      LOINC.medications,
      [
        ...input.currentPrescriptions.flatMap((rx) => prescriptionFacts(rx, texts)),
        ...input.externalTreatments.map((s) => externalTreatmentFact(s, texts)),
      ],
      texts.noMedication,
    ),
    required(
      texts.problems,
      LOINC.problems,
      input.activeProblems.map((c) => ({
        line: c.onsetDate
          ? fmt(texts.since, { label: c.label, date: day(c.onsetDate) })
          : fmt(texts.recordedOn, { label: c.label, date: day(c.recordedAt) }),
        resource: conditionToFhir(c, opts),
      })),
      texts.noProblem,
    ),
    ...optional(
      texts.pastProblems,
      LOINC.pastProblems,
      input.pastProblems.map((c) => ({
        line: c.abatementDate
          ? fmt(texts.resolvedOn, { label: c.label, date: day(c.abatementDate) })
          : c.label,
        resource: conditionToFhir(c, opts),
      })),
    ),
    ...(input.pregnancy ? [pregnancySection(input.pregnancy, texts)] : []),
    ...optional(
      texts.immunizations,
      LOINC.immunizations,
      input.immunizations.map((im) => ({
        line: [
          im.label,
          day(im.administeredAt),
          ...(im.doseNumber != null ? [fmt(texts.dose, { n: im.doseNumber })] : []),
          ...(im.lotNumber ? [fmt(texts.lot, { lot: im.lotNumber })] : []),
        ].join(', '),
        resource: immunizationToFhir(im, opts),
      })),
    ),
  ]

  const compositionId = newUuid()
  const composition: FhirResource = {
    resourceType: 'Composition',
    id: compositionId,
    meta: { profile: [`${HL7_NAME.ipsProfile}/Composition-uv-ips`] } as FhirResource['meta'],
    language: input.language,
    // Assembled from the record, read through by nobody: not a document someone vouches for.
    status: 'preliminary',
    type: loinc(LOINC.summary),
    subject,
    date: input.at,
    author: [author],
    custodian: author,
    text: narrative(
      `<p>${escapeXml(fmt(texts.intro, { date: day(input.at), facility: facility.name }))}</p>`,
    ),
    title: texts.title,
    section: sections,
  }

  return {
    resourceType: 'Bundle',
    type: 'document',
    language: input.language,
    meta: {
      profile: [`${HL7_NAME.ipsProfile}/Bundle-uv-ips`, igProfileUri(IG_PROFILE_NAME.patientSummary)],
    },
    identifier: { system: 'urn:ietf:rfc:3986', value: `urn:uuid:${newUuid()}` },
    timestamp: input.at,
    // The composition comes first: that is what makes it a document.
    entry: [{ fullUrl: `urn:uuid:${compositionId}`, resource: composition }, ...entries],
  }
}

/**
 * In words only: the profile codes a pregnancy in SNOMED CT, which the product does not ship, and a
 * receiver must not miss it for that. The due date is the one the record holds, never worked out here.
 */
function pregnancySection(pregnancy: Pregnancy, texts: Texts): SummarySection {
  const line = pregnancy.edd
    ? fmt(texts.pregnancyDue, { date: day(pregnancy.edd) })
    : texts.pregnancyOngoing
  return {
    title: texts.pregnancy,
    code: loinc(LOINC.pregnancy),
    text: narrative(`<p>${escapeXml(line)}</p>`),
  }
}

function withoutLocal(resource: FhirResource): FhirResource {
  const kept = { ...resource }
  for (const key of LOCAL_ONLY) delete kept[key]
  return kept
}

/** Points a resource at the one patient of the document, whichever merged record it was noted on. */
function about(patient: FhirReference, resource: FhirResource): FhirResource {
  return 'patient' in resource ? { ...resource, patient } : { ...resource, subject: patient }
}

function allergyFacts(patient: Patient, active: readonly AllergyIntolerance[], texts: Texts): Fact[] {
  const facts = active.map((a): Fact => {
    const named = a.reaction ? `${a.allergenLabel} (${a.reaction})` : a.allergenLabel
    return {
      line:
        a.verificationStatus === 'confirmed' ? named : fmt(texts.unconfirmedAllergy, { allergy: named }),
      resource: allergyToFhir(a),
    }
  })
  const summary = unlistedAllergySummary(patient, active)
  if (summary) {
    facts.push({
      line: fmt(texts.freeTextAllergy, { allergy: summary }),
      resource: allergySummaryToFhir(patient.id, summary),
    })
  }
  return facts
}

/**
 * One fact per line that is a treatment. `active` whatever the dispensing says: a request is
 * `completed` once everything was handed over, and here it would read as a treatment that is over.
 */
function prescriptionFacts(rx: Prescription, texts: Texts): Fact[] {
  const requests = prescriptionToFhir(rx)
  return rx.lines.flatMap((line, i) =>
    isPrescribableLine(line)
      ? [
          {
            line: fmt(texts.prescribedOn, {
              label: line.label,
              dosage: line.dosage.trim(),
              date: day(rx.prescribedAt),
            }),
            resource: { ...requests[i], status: 'active' },
          },
        ]
      : [],
  )
}

/** IPS wants to know since when; the record knows when it was told, which is not the same. */
function externalTreatmentFact(s: MedicationStatement, texts: Texts): Fact {
  return {
    line: fmt(texts.takenOutside, {
      label: s.dosage ? `${s.label}, ${s.dosage}` : s.label,
      date: day(s.recordedAt),
    }),
    resource: {
      ...medicationStatementToFhir(s),
      _effectiveDateTime: {
        extension: [
          {
            url: HL7_NAME.dataAbsentReason,
            valueCode: 'unknown',
          },
        ],
      },
    },
  }
}
