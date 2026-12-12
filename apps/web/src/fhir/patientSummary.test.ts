import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type {
  AllergyIntolerance,
  Condition,
  Immunization,
  MedicationStatement,
  Patient,
  Pregnancy,
  Prescription,
} from '@kenelafia/domain/entities'
import { IG_PROFILE_NAME, igProfileUri } from '@kenelafia/domain/fhir/namespace'
import { bundleFor } from '@/i18n'
import { buildPatientSummary, type FhirDocument, type PatientSummaryInput } from './patientSummary'
import type { FhirResource } from './resources'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const texts = bundleFor('fr').patientSummaryDocument

const meta = {
  siteId: uuid(1),
  version: 2,
  updatedAt: '2026-11-02T10:00:00.000Z',
  updatedAtHlc: '1:1:device-1',
  fieldMeta: { label: { hlc: '1:1:device-1', deviceId: 'device-1' } },
}
const patient = {
  ...meta,
  kind: 'Patient',
  id: uuid(2),
  readableId: 'CSK-1',
  family: 'Diallo',
  given: ['Awa'],
  gender: 'female',
  birthDate: '1990-07-01',
  birthDatePrecision: 'year',
} as unknown as Patient
const condition = (over: Partial<Condition> = {}) =>
  ({
    ...meta,
    kind: 'Condition',
    id: uuid(3),
    patientId: patient.id,
    code: 'HTA',
    label: 'Hypertension',
    clinicalStatus: 'active',
    recordedAt: '2026-11-02',
    encounterId: uuid(90),
    ...over,
  }) as Condition
const allergy = {
  ...meta,
  kind: 'AllergyIntolerance',
  id: uuid(4),
  patientId: patient.id,
  allergenCode: 'PENICILLINE',
  allergenLabel: 'Pénicilline',
  category: 'medication',
  clinicalStatus: 'active',
  verificationStatus: 'confirmed',
  reaction: 'Urticaire',
  recordedAt: '2026-11-02',
  recordedBy: uuid(91),
} as unknown as AllergyIntolerance
const prescription = {
  ...meta,
  kind: 'Prescription',
  id: uuid(5),
  patientId: patient.id,
  encounterId: uuid(90),
  prescriberId: uuid(91),
  prescribedAt: '2026-11-02',
  // Everything was handed over; the course still runs.
  status: 'completed',
  supersedes: uuid(92),
  lines: [
    { label: 'Amlodipine 5 mg', dosage: '1 cp le matin' },
    { label: 'Ligne sans posologie', dosage: ' ' },
  ],
} as unknown as Prescription
const external = {
  ...meta,
  kind: 'MedicationStatement',
  id: uuid(6),
  patientId: patient.id,
  status: 'active',
  source: 'traditional',
  label: 'Tisane de kinkéliba',
  recordedAt: '2026-11-02',
  recordedBy: uuid(91),
} as unknown as MedicationStatement
const dose = {
  ...meta,
  kind: 'Immunization',
  id: uuid(7),
  patientId: patient.id,
  status: 'completed',
  administeredAt: '2026-10-01',
  vaccineCode: 'BCG',
  label: 'BCG',
  doseNumber: 1,
  lotNumber: 'L-1',
  performerId: uuid(91),
} as unknown as Immunization

const summary = (over: Partial<PatientSummaryInput> = {}) =>
  buildPatientSummary({
    patient,
    facility: { id: uuid(1), name: 'Cabinet <Test> & Fils' },
    activeProblems: [],
    pastProblems: [],
    activeAllergies: [],
    currentPrescriptions: [],
    externalTreatments: [],
    immunizations: [],
    at: '2026-12-12T09:00:00.000Z',
    language: 'fr',
    texts,
    ...over,
  })
const full = () =>
  summary({
    activeProblems: [condition()],
    pastProblems: [
      condition({
        id: uuid(8),
        clinicalStatus: 'resolved',
        abatementDate: '2026-06-01',
        label: 'Angine',
      }),
    ],
    activeAllergies: [allergy],
    currentPrescriptions: [prescription],
    externalTreatments: [external],
    immunizations: [dose],
  })

interface Section {
  code: { coding: { code: string }[] }
  title: string
  text: { status: string; div: string }
  entry?: { reference: string }[]
  emptyReason?: { coding?: unknown; text: string }
}
const composition = (doc: FhirDocument) => doc.entry[0].resource
const sections = (doc: FhirDocument) => composition(doc).section as Section[]
const section = (doc: FhirDocument, code: string) =>
  sections(doc).find((s) => s.code.coding[0].code === code)
const resources = (doc: FhirDocument, type: string) =>
  doc.entry.map((e) => e.resource).filter((r) => r.resourceType === type)

/** Every `reference` in a resource, however deep. */
function references(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(references)
  if (value === null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, v]) =>
    key === 'reference' && typeof v === 'string' ? [v] : references(v),
  )
}

describe('buildPatientSummary — a FHIR document, as the IPS profile defines it', () => {
  it('is a document: composition first, one patient, an identifier and an instant', () => {
    const doc = full()
    expect(doc.type).toBe('document')
    expect(doc.identifier.value).toMatch(/^urn:uuid:/)
    expect(doc.timestamp).toBe('2026-12-12T09:00:00.000Z')
    expect(composition(doc)).toMatchObject({
      resourceType: 'Composition',
      type: { coding: [{ system: 'http://loinc.org', code: '60591-5' }] },
      date: '2026-12-12T09:00:00.000Z',
      title: texts.title,
    })
    expect(resources(doc, 'Composition')).toHaveLength(1)
    expect(resources(doc, 'Patient')).toHaveLength(1)
    expect(doc.meta.profile).toEqual([
      'http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips',
      igProfileUri(IG_PROFILE_NAME.patientSummary),
    ])
    // Entries of a document carry no write instruction.
    for (const e of doc.entry) expect(Object.keys(e).sort()).toEqual(['fullUrl', 'resource'])
  })

  it('carries the profile the conformance document quotes', () => {
    const written = readFileSync(
      fileURLToPath(new URL('../../../../docs/fhir/conformance-profile.md', import.meta.url)),
      'utf8',
    )
    for (const profile of full().meta.profile) expect(written).toContain(profile)
  })

  it('stands alone: every reference resolves inside it, under a valid and unique address', () => {
    const doc = full()
    const addresses = doc.entry.map((e) => e.fullUrl)
    expect(new Set(addresses).size).toBe(addresses.length)
    for (const a of addresses) {
      expect(a).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    }
    const pointed = references(doc)
    expect(pointed.length).toBeGreaterThan(10)
    expect(pointed.filter((r) => !addresses.includes(r))).toEqual([])
  })

  it('leaves out what only means something here: devices, clocks, visits, staff', () => {
    const text = JSON.stringify(full())
    expect(text).not.toContain('device-1')
    expect(text).not.toContain(uuid(90))
    expect(text).not.toContain(uuid(91))
    expect(text).not.toContain(uuid(92))
  })

  it('is not presented as vouched for by anyone', () => {
    expect(composition(full()).status).toBe('preliminary')
    expect(composition(full())).not.toHaveProperty('attester')
  })

  it('says in every summary that it may be incomplete, and whom to ask', () => {
    const { div } = composition(summary()).text as { div: string }
    expect(div).toContain('Cabinet &lt;Test&gt; &amp; Fils')
    expect(div).toContain('Il peut être incomplet')
    expect(composition(full()).text).toEqual(composition(summary()).text)
  })

  it('names the facility as its author, and no member of the staff', () => {
    const doc = full()
    expect(resources(doc, 'Organization')).toMatchObject([{ name: 'Cabinet <Test> & Fils' }])
    expect(resources(doc, 'Practitioner')).toEqual([])
  })
})

describe('buildPatientSummary — what it says', () => {
  it('never turns an empty list into « none »: the required sections say nothing is recorded', () => {
    const doc = summary()
    expect(sections(doc).map((s) => s.code.coding[0].code)).toEqual(['48765-2', '10160-0', '11450-4'])
    for (const s of sections(doc)) {
      expect(s.entry).toBeUndefined()
      expect(s.emptyReason?.text).toContain('Cela ne veut pas dire')
      expect(s.emptyReason).not.toHaveProperty('coding')
      expect(s.text.div).toContain('Cela ne veut pas dire')
    }
    expect(JSON.stringify(doc)).not.toMatch(/nilknown|no-known/)
  })

  it('gives each section its facts, for a person and for a machine', () => {
    const doc = full()
    for (const s of sections(doc)) {
      expect(s.emptyReason).toBeUndefined()
      expect(s.entry).toHaveLength(s.text.div.split('<li>').length - 1)
    }
    expect(section(doc, '11450-4')?.text.div).toContain('Hypertension — noté le 2026-11-02')
    expect(section(doc, '11348-0')?.text.div).toContain('Angine — résolu le 2026-06-01')
    expect(section(doc, '48765-2')?.text.div).toContain('Pénicilline (Urticaire)')
    expect(section(doc, '11369-6')?.text.div).toContain('BCG, 2026-10-01, dose 1, lot L-1')
  })

  it('carries the allergy noted as free text, and says nobody confirmed it', () => {
    const doc = summary({ patient: { ...patient, allergiesSummary: 'Iode' } })
    expect(section(doc, '48765-2')?.text.div).toContain('Iode — noté en texte libre, non confirmé')
    expect(resources(doc, 'AllergyIntolerance')).toMatchObject([
      { code: { text: 'Iode' }, verificationStatus: { coding: [{ code: 'unconfirmed' }] } },
    ])
  })

  it('lists a treatment as current once it was handed over, and skips a line that is not one yet', () => {
    const doc = summary({ currentPrescriptions: [prescription] })
    expect(resources(doc, 'MedicationRequest')).toMatchObject([
      { status: 'active', medicationCodeableConcept: { text: 'Amlodipine 5 mg' } },
    ])
    expect(section(doc, '10160-0')?.text.div).not.toContain('Ligne sans posologie')
  })

  it('does not pretend to know since when an outside treatment is taken', () => {
    const [statement] = resources(summary({ externalTreatments: [external] }), 'MedicationStatement')
    expect(statement).not.toHaveProperty('effectiveDateTime')
    expect((statement._effectiveDateTime as FhirResource).extension).toMatchObject([
      { valueCode: 'unknown' },
    ])
  })

  it('says a pregnancy in words, with the due date of the record or that there is none', () => {
    const pregnancy = {
      ...meta,
      kind: 'Pregnancy',
      id: uuid(9),
      patientId: patient.id,
      status: 'ongoing',
    } as unknown as Pregnancy
    const told = (p: Pregnancy) => section(summary({ pregnancy: p }), '10162-6')?.text.div
    expect(told({ ...pregnancy, edd: '2027-01-15' })).toContain('terme prévu le 2027-01-15')
    expect(told(pregnancy)).toContain('terme non renseigné')
    expect(section(summary(), '10162-6')).toBeUndefined()
  })

  it('speaks of one patient, whichever merged record a fact was noted on', () => {
    const doc = summary({ activeProblems: [condition({ patientId: uuid(99) })] })
    expect(JSON.stringify(doc)).not.toContain(uuid(99))
    expect(resources(doc, 'Condition')).toMatchObject([{ subject: composition(doc).subject }])
  })

  it('writes what was typed as text, never as markup', () => {
    const doc = summary({ activeProblems: [condition({ label: '<img src=x> & "fièvre"' })] })
    const div = section(doc, '11450-4')?.text.div ?? ''
    expect(div).toContain('&lt;img src=x&gt; &amp; &quot;fièvre&quot;')
    expect(div).not.toContain('<img')
  })
})
