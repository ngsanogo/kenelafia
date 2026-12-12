import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type {
  Attachment,
  ClinicalReport,
  Delivery,
  Encounter,
  FormResponse,
  Observation,
  Patient,
  Pregnancy,
  ObservationValue,
  AllergyIntolerance,
} from '@kenelafia/domain/entities'
import type { ValueType } from '@/core/valueType'
import {
  attachmentToFhir,
  buildEncounterBundle,
  buildPatientBundle,
  clinicalReportToFhir,
  encounterToFhir,
  fhirToValue,
  formDefinitionToFhir,
  formResponseToFhir,
  motherRelatedPersonToFhir,
  observationToFhir,
  patientToFhir,
  pregnancyToFhir,
  valueToFhir,
} from './resources'
import { CPN_FORM } from '@/clinical/cpnForm'
import { VITALS_FORM } from '@/clinical/vitalsForm'
import { fromB64 } from '@/core/keyvault'
import { conceptToCodeable, getConcept } from '@/clinical/registry'
import { localCodeOf, type CodeableConcept } from '@kenelafia/domain/coding'
import {
  CODE_SYSTEM,
  EXTENSION,
  EXTERNAL_SYSTEM,
  FHIR_BASE,
  identifierSystemUri,
  IG_PROFILE_NAME,
  igProfileUri,
} from '@kenelafia/domain/fhir/namespace'

// An operator's coding pack with a made-up code from U90–U99 (assigned to no diagnosis).
vi.mock('@/clinical/coding-pack.json', () => ({
  default: {
    format: 'kenelafia-coding-pack',
    v: 1,
    icd10: { 'VS_DIAGNOSTIC_OBSTETRICAL/PREECLAMPSIE': 'U98.1' },
  },
}))

const meta = {
  siteId: 'site-1',
  originDeviceId: 'd1',
  version: 2,
  createdAt: '2026-04-01T10:00:00Z',
  createdBy: 'u',
  createdDevice: 'd1',
  updatedAt: '2026-04-01T10:05:00Z',
  updatedBy: 'u',
  updatedDevice: 'd1',
  updatedAtHlc: '000000001700000:00001:d1',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

const patient: Patient = {
  ...meta,
  id: 'p1',
  kind: 'Patient',
  readableId: 'CSK-2600001X',
  family: 'Traoré',
  given: ['Awa'],
  gender: 'female',
  birthDate: '1994-05-02',
  birthDatePrecision: 'day',
  birthDateEstimated: false,
  familyNormalized: 'traore',
  givenNormalized: 'awa',
  familyPhonetic: 'T600',
}
const pregnancy: Pregnancy = {
  ...meta,
  id: 'pg1',
  kind: 'Pregnancy',
  patientId: 'p1',
  status: 'ongoing',
  lmp: '2026-01-01',
  edd: '2026-10-08',
  eddMethod: 'lmp',
}
const encounter: Encounter = {
  ...meta,
  id: 'e1',
  kind: 'Encounter',
  patientId: 'p1',
  pregnancyId: 'pg1',
  type: { coding: [{ system: 's', code: 'CPN1' }], text: '1re CPN' },
  status: 'in-progress',
  periodStart: '2026-04-01',
}

function obs(
  conceptCode: string,
  valueType: ValueType,
  value: ObservationValue,
  over: Partial<Observation> = {},
): Observation {
  return {
    ...meta,
    id: `o-${conceptCode}`,
    kind: 'Observation',
    patientId: 'p1',
    encounterId: 'e1',
    pregnancyId: 'pg1',
    code: conceptToCodeable(conceptCode),
    conceptCode,
    valueType,
    value,
    status: 'final',
    effectiveDateTime: '2026-04-01',
    ...over,
  }
}

function report(over: Partial<ClinicalReport> = {}): ClinicalReport {
  return {
    ...meta,
    id: 'cr1',
    kind: 'ClinicalReport',
    patientId: 'p1',
    encounterId: 'e1',
    authorId: 'u1',
    authorName: 'Dr Diarra',
    title: 'Consultation du 1er avril',
    narrative: 'Patiente à 24 SA, tension normale. Contrôle dans 4 semaines.',
    status: 'final',
    finalizedAt: '2026-04-01T10:30:00Z',
    signature: {
      signatoryId: 'u1',
      signatoryName: 'Dr Diarra',
      signatoryRole: 'Physician',
      signedAt: '2026-04-01T10:30:00Z',
      contentHash: 'a'.repeat(64),
    },
    ...over,
  }
}

function attachment(over: Partial<Attachment> = {}): Attachment {
  return {
    ...meta,
    id: 'att1',
    kind: 'Attachment',
    patientId: 'p1',
    encounterId: 'e1',
    title: 'Résultat NFS externe',
    category: 'lab-result',
    contentType: 'application/pdf',
    size: 12345,
    sha256: 'ff'.repeat(32),
    fileName: 'nfs.pdf',
    ...over,
  }
}

/** Identifiers MINUS the facility's own record number, which always leads the list. */
function issued(r: ReturnType<typeof patientToFhir>) {
  return (r.identifier as { system: string; value: string }[]).slice(1)
}

describe('FHIR builders — boundary', () => {
  it('Patient: readable identifier, HLC/site extensions, name', () => {
    const r = patientToFhir(patient)
    expect(r.resourceType).toBe('Patient')
    expect((r.extension ?? []).some((e) => e.url === EXTENSION.hlc)).toBe(true)
    expect(r.birthDate).toBe('1994-05-02')
  })

  /**
   * FABRICATED digits, real NINA shape. Acceptance criterion of the identifiers issue: every
   * identifier is projected under ITS OWN system — one exported without its assigning authority
   * cannot be reconciled against anything.
   */
  it('Patient: each identifier is projected under its own system', () => {
    const r = patientToFhir({
      ...patient,
      identifiers: [
        { system: 'nina', value: '12345678901234N' },
        { system: 'insurance', value: 'AMO-77' },
      ],
    })
    expect(r.identifier).toEqual([
      { system: `${CODE_SYSTEM.local}/readable-id`, value: patient.readableId },
      { system: identifierSystemUri('nina', 'any'), value: '12345678901234N' },
      { system: identifierSystemUri('insurance', 'any'), value: 'AMO-77' },
    ])
  })

  it('Patient: the same value under two systems stays two distinct identifiers', () => {
    const r = patientToFhir({
      ...patient,
      identifiers: [
        { system: 'nina', value: '1234' },
        { system: 'cni', value: '1234' },
      ],
    })
    expect(issued(r)).toEqual([
      { system: identifierSystemUri('nina', 'any'), value: '1234' },
      { system: identifierSystemUri('cni', 'any'), value: '1234' },
    ])
  })

  it('Patient: a record carrying no identifier still exports its record number', () => {
    const r = patientToFhir(patient)
    expect(r.identifier).toEqual([
      { system: `${CODE_SYSTEM.local}/readable-id`, value: patient.readableId },
    ])
  })

  it('Patient: projects phone telecom from the shared Patient shape', () => {
    expect(patientToFhir({ ...patient, phone: '+22300700000' }).telecom).toEqual([
      { system: 'phone', value: '+22300700000' },
    ])
  })

  it('Patient: projects deceased[x] — dated form when the date is known', () => {
    const r = patientToFhir({ ...patient, deceasedBoolean: true, deceasedDateTime: '2026-03-01' })
    expect(r.deceasedDateTime).toBe('2026-03-01')
    expect('deceasedBoolean' in r).toBe(false)
  })

  it('Patient: projects the boolean when deceased with no date', () => {
    const r = patientToFhir({ ...patient, deceasedBoolean: true })
    expect(r.deceasedBoolean).toBe(true)
    expect('deceasedDateTime' in r).toBe(false)
  })

  it('Patient: a living patient carries no deceased[x], but a reversed mark projects false', () => {
    expect('deceasedBoolean' in patientToFhir(patient)).toBe(false)
    expect('deceasedDateTime' in patientToFhir(patient)).toBe(false)
    expect(patientToFhir({ ...patient, deceasedBoolean: false }).deceasedBoolean).toBe(false)
  })

  it('Patient: active is true by default and when explicitly active, false when inactive (#83)', () => {
    // Absent active → active (FHIR default); explicit inactive drives active:false, distinct from
    // deceased and from soft-delete.
    expect(patientToFhir(patient).active).toBe(true)
    expect(patientToFhir({ ...patient, active: true }).active).toBe(true)
    expect(patientToFhir({ ...patient, active: false }).active).toBe(false)
    // A deceased-but-not-inactive record stays active in FHIR (independent facts).
    expect(patientToFhir({ ...patient, deceasedBoolean: true }).active).toBe(true)
  })

  it('RelatedPerson: the mother is projected on the CHILD with relationship MTH', () => {
    const mother: Patient = { ...patient, id: 'mum', family: 'Traoré', given: ['Awa'] }
    const child: Patient = { ...patient, id: 'kid', family: 'Traoré', given: ['Bébé'] }
    const rp = motherRelatedPersonToFhir(child, mother)
    expect(rp.resourceType).toBe('RelatedPerson')
    expect(rp.id).toBe('rp-kid-mother') // deterministic, no random
    expect(rp.patient).toEqual({ reference: 'Patient/kid' })
    expect(rp.relationship).toEqual([
      { coding: [{ system: EXTERNAL_SYSTEM.roleCode, code: 'MTH', display: 'mother' }] },
    ])
    expect(rp.name).toBeUndefined()
    expect(rp.gender).toBeUndefined()
    expect(rp.birthDate).toBeUndefined()
    expect(rp.extension).toEqual([
      { url: EXTENSION.relatedPatient, valueReference: { reference: 'Patient/mum' } },
    ])
  })

  it('buildPatientBundle: a linked mother becomes a RelatedPerson entry, related to the patient', () => {
    const mother: Patient = { ...patient, id: 'mum', family: 'Traoré', given: ['Awa'] }
    const bundle = buildPatientBundle(patient, [], [], [], { mother })
    const rp = bundle.entry.find((e) => e.resource.resourceType === 'RelatedPerson')
    expect(rp?.resource.patient).toEqual({ reference: `Patient/${patient.id}` })
    expect(rp?.request.url).toBe(`RelatedPerson/rp-${patient.id}-mother`)
  })

  it('buildPatientBundle: no mother → no RelatedPerson; a self-reference is refused', () => {
    expect(
      buildPatientBundle(patient, [], [], []).entry.some(
        (e) => e.resource.resourceType === 'RelatedPerson',
      ),
    ).toBe(false)
    // A record is never its own mother, even if the caller passes one in.
    expect(
      buildPatientBundle(patient, [], [], [], { mother: patient }).entry.some(
        (e) => e.resource.resourceType === 'RelatedPerson',
      ),
    ).toBe(false)
  })

  it('fieldMeta (per-field LWW) emitted as a composite extension (sync-ready)', () => {
    const p: Patient = {
      ...patient,
      fieldMeta: { family: { hlc: '000000001700000:00002:d1', deviceId: 'd1' } },
    }
    const r = patientToFhir(p)
    const fm = (r.extension ?? []).find((e) => e.url === EXTENSION.fieldMeta)
    expect(fm).toBeDefined()
    const familyExt = fm?.extension?.find((e) => e.url === 'family')
    expect(familyExt?.extension?.find((e) => e.url === 'hlc')?.valueString).toBe(
      '000000001700000:00002:d1',
    )
    expect(familyExt?.extension?.find((e) => e.url === 'deviceId')?.valueString).toBe('d1')
  })

  it('Pregnancy → EpisodeOfCare (period.start = LMP, LMP extension)', () => {
    const r = pregnancyToFhir(pregnancy)
    expect(r.resourceType).toBe('EpisodeOfCare')
    expect((r.period as { start: string }).start).toBe('2026-01-01')
    expect(
      (r.extension ?? []).some((e) => e.url === EXTENSION.lmp && e.valueDate === '2026-01-01'),
    ).toBe(true)
  })

  it('correction: Observation.derivedFrom points at the superseded one', () => {
    const r = observationToFhir(obs('poids', 'quantity', 62, { supersedes: 'o-old' }))
    expect(r.derivedFrom).toEqual([{ reference: 'Observation/o-old' }])
  })

  it('"1 encounter = 1 bundle": PUT by stable UUID, transaction type', () => {
    const bundle = buildEncounterBundle(encounter, [obs('poids', 'quantity', 60)], {
      patient,
      pregnancy,
    })
    expect(bundle.type).toBe('transaction')
    expect(bundle.entry.every((e) => e.request.method === 'PUT')).toBe(true)
    expect(bundle.entry[0].fullUrl).toBe('urn:uuid:p1')
    expect(bundle.entry.map((e) => e.resource.resourceType)).toEqual([
      'Patient',
      'EpisodeOfCare',
      'Encounter',
      'Observation',
    ])
  })

  /**
   * The expected labels are LITERAL, not built via `answerLabel` (the function under test): that
   * would make the assertion a tautology, and `answerLabel`'s fallback to the raw code would hide a
   * value set that lost its French labels. 'SIEGE' → 'Siège' is chosen because code and label differ.
   */
  it.each([
    ['CEPHALIQUE', 'Céphalique'],
    ['SIEGE', 'Siège'],
    ['NON_DETERMINE', 'Non déterminée'],
  ])(
    'coded answer %s carries the French label %s in display + text (self-describing on a USB stick)',
    (code, frLabel) => {
      const fhir = observationToFhir(obs('presentation-foetale', 'code', code))
      const cc = fhir.valueCodeableConcept as {
        text?: string
        coding?: { code?: string; display?: string }[]
      }
      expect(cc.text).toBe(frLabel)
      expect(cc.coding?.[0]?.display).toBe(frLabel)
      expect(cc.coding?.[0]?.code).toBe(code)
      // The label must be a real label, never the fallback to the raw code.
      expect(cc.text).not.toBe(code)
    },
  )

  it('composite Observation: component[] exported, nothing silently dropped', () => {
    const o = obs('ta-systolique', 'quantity', 0, {
      value: undefined,
      components: [
        {
          code: conceptToCodeable('ta-systolique'),
          valueType: 'quantity',
          value: 120,
          unit: 'mmHg',
          unitCode: 'mm[Hg]',
        },
        {
          code: conceptToCodeable('ta-diastolique'),
          valueType: 'quantity',
          value: 80,
          unit: 'mmHg',
          unitCode: 'mm[Hg]',
        },
      ],
    })
    const fhir = observationToFhir(o)
    const comp = fhir.component as { valueQuantity?: { value: number } }[]
    expect(comp).toHaveLength(2)
    expect(comp[0].valueQuantity?.value).toBe(120)
    expect(comp[1].valueQuantity?.value).toBe(80)
    expect(fhir.valueQuantity).toBeUndefined() // no value[x] at the root level
  })

  it('bundle: rejects an Observation from another Encounter (dangling reference)', () => {
    const foreign = obs('poids', 'quantity', 60, { encounterId: 'autre-encounter' })
    expect(() => buildEncounterBundle(encounter, [foreign], { patient, pregnancy })).toThrow(
      /outside bundle/,
    )
  })

  it('bundle: rejects a Patient inconsistent with the context', () => {
    const otherPatient = { ...patient, id: 'p-autre' }
    expect(() => buildEncounterBundle(encounter, [], { patient: otherPatient })).toThrow(/[Pp]atient/)
  })

  it('resource-level round trip: conceptCode, value, date, status, supersedes', () => {
    const original = obs('hauteur-uterine', 'quantity', 24, {
      supersedes: 'o-prev',
      effectiveDateTime: '2026-05-01',
      status: 'corrected',
    })
    const fhir = observationToFhir(original)
    // Inline reconstruction — the sync receiver will do the same; no production deserialiser at MVP.
    const conceptCode = localCodeOf(fhir.code as CodeableConcept)!
    const valueType = getConcept(conceptCode)!.valueType
    expect(conceptCode).toBe('hauteur-uterine')
    expect(fhirToValue(valueType, fhir as Record<string, unknown>)).toBe(24)
    expect(fhir.effectiveDateTime).toBe('2026-05-01')
    expect(fhir.status).toBe('corrected')
    expect((fhir.derivedFrom as { reference: string }[])[0].reference).toBe('Observation/o-prev')
  })
})

describe('value[x] round trip — no silent loss', () => {
  const cases: { vt: ValueType; v: ObservationValue }[] = [
    { vt: 'quantity', v: 20 },
    { vt: 'integer', v: 140 },
    { vt: 'string', v: 'RAS' },
    { vt: 'boolean', v: true },
    { vt: 'dateTime', v: '2026-05-01' },
    { vt: 'code', v: 'SIEGE' },
  ]
  for (const c of cases) {
    it(`${c.vt} preserves the value`, () => {
      const fhir = valueToFhir(c.vt, c.v, { unit: 'cm', unitCode: 'cm', code: { coding: [] } })
      expect(fhirToValue(c.vt, fhir)).toBe(c.v)
    })
  }
})

describe('encounterToFhir', () => {
  it('every visit is ambulatory (AMB)', () => {
    const fhir = encounterToFhir(encounter)
    expect(fhir.class).toEqual({
      system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
      code: 'AMB',
      display: 'ambulatoire',
    })
    expect(fhir.location).toBeUndefined()
    expect(fhir.hospitalization).toBeUndefined()
  })

  it('projects performers as participants (primary → PPRF, individual → Practitioner)', () => {
    const withPerformers: Encounter = {
      ...encounter,
      performers: [
        { practitionerId: 'midwife-9', role: 'primary' },
        { practitionerId: 'doctor-3', role: 'supervising' },
      ],
    }
    const parts = encounterToFhir(withPerformers).participant as {
      type: { coding: { code: string }[] }[]
      individual: { reference: string }
    }[]
    expect(parts).toHaveLength(2)
    expect(parts[0].individual.reference).toBe('Practitioner/midwife-9')
    expect(parts[0].type[0].coding[0].code).toBe('PPRF')
    expect(parts[1].type[0].coding[0].code).toBe('ATND')
  })

  it('omits participant when no performer is recorded', () => {
    expect(encounterToFhir(encounter).participant).toBeUndefined()
  })
})

describe('barrier 1.9 — conditional disclosure of the ICD-10 diagnosis code', () => {
  const dx = () => obs('diagnostic-obstetrical', 'code', 'PREECLAMPSIE') // → U98.1 in the mocked pack

  function icd10Codes(cc: unknown): string[] {
    const coding = (cc as { coding?: { system?: string; code?: string }[] })?.coding ?? []
    return coding.filter((c) => c.system === EXTERNAL_SYSTEM.icd10).map((c) => c.code ?? '')
  }

  it('default: emits the ICD-10 coding (sync / direct projection unchanged)', () => {
    const fhir = observationToFhir(dx())
    expect(icd10Codes(fhir.valueCodeableConcept)).toEqual(['U98.1'])
  })

  it('emitStandardDiagnosisCodes=false: WITHHOLDS the ICD-10 but keeps the local code + French label', () => {
    const fhir = observationToFhir(dx(), { emitStandardDiagnosisCodes: false })
    const cc = fhir.valueCodeableConcept as {
      text?: string
      coding?: { system?: string; code?: string }[]
    }
    expect(icd10Codes(cc)).toEqual([]) // no diagnostic classification disclosed
    expect(cc.text).toBe('Pré-éclampsie') // the care content (French label) stays
    expect(cc.coding?.some((c) => c.code === 'PREECLAMPSIE')).toBe(true) // the LOCAL code stays
    // Round trip preserved: the internal value stays readable even though the ICD-10 is withheld.
    expect(fhirToValue('code', fhir as Record<string, unknown>)).toBe('PREECLAMPSIE')
  })

  it('buildPatientBundle propagates the option down to the observations', () => {
    const dxObs = obs('diagnostic-obstetrical', 'code', 'PREECLAMPSIE', {
      id: 'o-dx',
      encounterId: 'e1',
      pregnancyId: 'pg1',
    })
    const bundle = buildPatientBundle(patient, [pregnancy], [encounter], [dxObs], {
      emitStandardDiagnosisCodes: false,
    })
    const json = JSON.stringify(bundle)
    expect(json).not.toContain('U98.1')
    expect(json).toContain('PREECLAMPSIE') // the local code stays in the bundle
  })
})

describe('buildPatientBundle — complete patient record (step 1.10)', () => {
  it('assembles Patient + pregnancy + encounter + observations, PUT/UUID, transaction type', () => {
    const bundle = buildPatientBundle(patient, [pregnancy], [encounter], [obs('poids', 'quantity', 60)])
    expect(bundle.type).toBe('transaction')
    expect(bundle.entry.every((e) => e.request.method === 'PUT')).toBe(true)
    expect(bundle.entry[0].fullUrl).toBe('urn:uuid:p1')
    expect(bundle.entry.map((e) => e.resource.resourceType)).toEqual([
      'Patient',
      'EpisodeOfCare',
      'Encounter',
      'Observation',
    ])
    // IG profile DISTINCT from the encounter one (a record ≠ a single encounter).
    expect(bundle.meta.profile[0]).toMatch(/patient-record-bundle/)
  })

  it('includes the structured AllergyIntolerance right after the Patient', () => {
    const allergy: AllergyIntolerance = {
      ...meta,
      id: 'alg-1',
      kind: 'AllergyIntolerance',
      patientId: 'p1',
      allergenCode: 'PENICILLINE',
      allergenLabel: 'Pénicilline',
      category: 'medication',
      clinicalStatus: 'active',
      verificationStatus: 'confirmed',
      recordedAt: '2026-04-01T10:00:00Z',
      recordedBy: 'u',
    }
    const bundle = buildPatientBundle(
      patient,
      [pregnancy],
      [encounter],
      [obs('poids', 'quantity', 60)],
      {
        allergies: [allergy],
      },
    )
    expect(bundle.entry.map((e) => e.resource.resourceType)).toEqual([
      'Patient',
      'AllergyIntolerance',
      'EpisodeOfCare',
      'Encounter',
      'Observation',
    ])
  })

  it('rejects an allergy belonging to another patient', () => {
    const allergy: AllergyIntolerance = {
      ...meta,
      id: 'alg-x',
      kind: 'AllergyIntolerance',
      patientId: 'p-autre',
      allergenCode: 'PENICILLINE',
      allergenLabel: 'Pénicilline',
      category: 'medication',
      clinicalStatus: 'active',
      verificationStatus: 'confirmed',
      recordedAt: '2026-04-01T10:00:00Z',
      recordedBy: 'u',
    }
    expect(() => buildPatientBundle(patient, [], [], [], { allergies: [allergy] })).toThrow(
      /different patient/,
    )
  })

  it('minimal record (patient alone, no pregnancy or encounter) is still a valid bundle', () => {
    const bundle = buildPatientBundle(patient, [], [], [])
    expect(bundle.entry).toHaveLength(1)
    expect(bundle.entry[0].resource.resourceType).toBe('Patient')
  })

  it('Immunization.route carries only the local route code', () => {
    const dose = {
      ...meta,
      id: 'im-1',
      kind: 'Immunization' as const,
      patientId: patient.id,
      status: 'completed' as const,
      administeredAt: '2026-04-01T10:00:00Z',
      vaccineCode: 'VAC-BCG',
      label: 'BCG',
      route: 'intradermal' as const,
    }
    const bundle = buildPatientBundle(patient, [], [], [], { immunizations: [dose] })
    const im = bundle.entry.find((e) => e.resource.resourceType === 'Immunization')!
      .resource as unknown as {
      route: { coding: { system: string; code: string }[] }
    }
    expect(im.route.coding).toEqual([{ system: CODE_SYSTEM.route, code: 'intradermal' }])
  })

  it('Immunization carries the candidate CVX coding only while the barrier is open', () => {
    const dose = {
      ...meta,
      id: 'im-2',
      kind: 'Immunization' as const,
      patientId: patient.id,
      status: 'completed' as const,
      administeredAt: '2026-04-01T10:00:00Z',
      vaccineCode: 'VAC-BCG',
      label: 'BCG',
    }
    const systems = (opts: { emitCandidateCodings?: boolean }) => {
      const bundle = buildPatientBundle(patient, [], [], [], { immunizations: [dose], ...opts })
      const im = bundle.entry.find((e) => e.resource.resourceType === 'Immunization')!
        .resource as unknown as { vaccineCode: { coding: { system: string }[] } }
      return im.vaccineCode.coding.map((c) => c.system)
    }
    expect(systems({})).toEqual([CODE_SYSTEM.vaccine, EXTERNAL_SYSTEM.cvx])
    expect(systems({ emitCandidateCodings: false })).toEqual([CODE_SYSTEM.vaccine])
  })

  it('Procedure.reasonCode (an ICD-10 indication) waits behind the diagnosis barrier', () => {
    const act = {
      ...meta,
      id: 'proc-icd',
      kind: 'Procedure' as const,
      patientId: patient.id,
      code: 'ACT-1',
      label: 'Pansement',
      category: 'nursing' as const,
      status: 'completed' as const,
      performedAt: '2026-04-01T10:20:00Z',
      indicationCode: 'U97.0',
    }
    const reason = (emitStandardDiagnosisCodes: boolean) => {
      const bundle = buildPatientBundle(patient, [], [], [], {
        procedures: [act],
        emitStandardDiagnosisCodes,
      })
      const pr = bundle.entry.find((e) => e.resource.resourceType === 'Procedure')!.resource
      return (pr as { reasonCode?: unknown }).reasonCode
    }
    expect(reason(true)).toEqual([{ coding: [{ system: EXTERNAL_SYSTEM.icd10, code: 'U97.0' }] }])
    expect(reason(false)).toBeUndefined()
  })

  it('rejects a pregnancy belonging to ANOTHER patient (never an inconsistent bundle)', () => {
    const foreignPreg: Pregnancy = { ...pregnancy, id: 'pg-x', patientId: 'p-autre' }
    expect(() => buildPatientBundle(patient, [foreignPreg], [], [])).toThrow(/different patient/)
  })

  it('rejects an encounter belonging to ANOTHER patient', () => {
    const foreignEnc: Encounter = {
      ...encounter,
      id: 'e-x',
      patientId: 'p-autre',
      pregnancyId: undefined,
    }
    expect(() => buildPatientBundle(patient, [], [foreignEnc], [])).toThrow(/different patient/)
  })

  it('rejects an observation whose encounter is MISSING from the bundle (dangling reference)', () => {
    const orphan = obs('poids', 'quantity', 60, { encounterId: 'e-absent' })
    expect(() => buildPatientBundle(patient, [pregnancy], [encounter], [orphan])).toThrow(
      /missing from bundle/,
    )
  })

  it('rejects an encounter referencing a pregnancy that is missing from the bundle', () => {
    const encNoPreg: Encounter = { ...encounter, pregnancyId: 'pg-absent' }
    expect(() => buildPatientBundle(patient, [], [encNoPreg], [])).toThrow(
      /pregnancy.*missing from bundle/,
    )
  })

  it('includes several encounters and their observations in the order supplied', () => {
    const e2: Encounter = { ...encounter, id: 'e2', periodStart: '2026-05-01' }
    const o1 = obs('poids', 'quantity', 60)
    const o2 = obs('ta-systolique', 'quantity', 120, { id: 'o2', encounterId: 'e2' })
    const bundle = buildPatientBundle(patient, [pregnancy], [encounter, e2], [o1, o2])
    expect(bundle.entry.map((e) => e.resource.id)).toEqual(['p1', 'pg1', 'e1', 'e2', 'o-poids', 'o2'])
  })

  it('corrected measurement: derivedFrom DROPPED when the earlier version is absent from the snapshot (self-consistency)', () => {
    // supersedes points at a soft-deleted obs, so never in the export bundle → dangling link removed.
    const corrected = obs('poids', 'quantity', 62, { supersedes: 'o-voidée-absente' })
    const bundle = buildPatientBundle(patient, [pregnancy], [encounter], [corrected])
    const obsEntry = bundle.entry.find((e) => e.resource.resourceType === 'Observation')!
    expect(obsEntry.resource.derivedFrom).toBeUndefined()
  })

  it('corrected measurement: derivedFrom KEPT when the earlier version is present in the snapshot', () => {
    const old = obs('poids', 'quantity', 60, { id: 'o-old' })
    const corrected = obs('poids', 'quantity', 62, { id: 'o-new', supersedes: 'o-old' })
    const bundle = buildPatientBundle(patient, [pregnancy], [encounter], [old, corrected])
    const newEntry = bundle.entry.find((e) => e.resource.id === 'o-new')!
    expect(newEntry.resource.derivedFrom).toEqual([{ reference: 'Observation/o-old' }])
  })
})

describe('buildPatientBundle — deliveries → the delivery-act Procedure (#328)', () => {
  const delivery: Delivery = {
    ...meta,
    id: 'del-1',
    kind: 'Delivery',
    patientId: 'p1',
    pregnancyId: 'pg1',
    encounterId: 'e1',
    status: 'completed',
    laborOnsetAt: '2026-04-01T02:00:00Z',
    deliveredAt: '2026-04-01T09:30:00Z',
    deliveryMode: 'VOIE_BASSE_SPONTANEE',
    attendantId: 'midwife-1',
  }

  it('emits a Procedure entry for each delivery, coherent inside the mother record', () => {
    const bundle = buildPatientBundle(patient, [pregnancy], [encounter], [], {
      deliveries: [delivery],
    })
    const proc = bundle.entry.find((e) => e.resource.id === 'del-1')
    expect(proc?.resource.resourceType).toBe('Procedure')
    expect(proc?.resource.subject).toMatchObject({ reference: 'Patient/p1' })
    expect(proc?.resource.encounter).toMatchObject({ reference: 'Encounter/e1' })
  })

  it('rejects a delivery belonging to ANOTHER patient (structural, fail loud)', () => {
    const foreign: Delivery = { ...delivery, id: 'del-x', patientId: 'p-autre' }
    expect(() => buildPatientBundle(patient, [], [], [], { deliveries: [foreign] })).toThrow(
      /different patient/,
    )
  })

  it('prunes the encounter reference when the birth visit is absent from the snapshot', () => {
    // The delivery names encounter `e1`, but no encounter is supplied → the reference would dangle.
    const bundle = buildPatientBundle(patient, [], [], [], { deliveries: [delivery] })
    const proc = bundle.entry.find((e) => e.resource.id === 'del-1')!
    expect(proc.resource.encounter).toBeUndefined()
  })
})

describe('clinicalReportToFhir — signed clinical report → DocumentReference', () => {
  it('signed DocumentReference: embedded narrative, authenticator, seal extension', () => {
    const r = clinicalReportToFhir(report())
    expect(r.resourceType).toBe('DocumentReference')
    expect(r.status).toBe('current')
    expect(r.docStatus).toBe('final')
    expect(r.subject).toEqual({ reference: 'Patient/p1' })
    expect(r.context).toEqual({ encounter: [{ reference: 'Encounter/e1' }] })
    // Embedded narrative (base64 text/plain) → self-contained document, restored faithfully.
    const content = (r.content as { attachment: { data: string; contentType: string } }[])[0]
    expect(content.attachment.contentType).toBe('text/plain; charset=utf-8')
    expect(new TextDecoder().decode(fromB64(content.attachment.data))).toBe(
      'Patiente à 24 SA, tension normale. Contrôle dans 4 semaines.',
    )
    // Signature: standard authenticator field + integrity seal carried in an extension.
    expect(r.authenticator).toEqual({ display: 'Dr Diarra' })
    const seal = (r.extension ?? []).find((e) => e.url === EXTENSION.reportSignature)
    expect(seal?.extension?.find((e) => e.url === 'signatureType')?.valueCode).toBe('author')
    expect(seal?.extension?.find((e) => e.url === 'contentHash')?.valueString).toBe('a'.repeat(64))
  })

  it('draft → docStatus preliminary, with no authenticator and no seal', () => {
    const r = clinicalReportToFhir(
      report({ status: 'draft', signature: undefined, finalizedAt: undefined }),
    )
    expect(r.docStatus).toBe('preliminary')
    expect(r.authenticator).toBeUndefined()
    expect((r.extension ?? []).some((e) => e.url === EXTENSION.reportSignature)).toBe(false)
  })

  it('amendment: docStatus amended + relatesTo=replaces, co-signature as a 2nd seal', () => {
    const r = clinicalReportToFhir(
      report({
        id: 'cr2',
        supersedes: 'cr1',
        coSignature: {
          signatoryId: 'u2',
          signatoryName: 'Dr Koné',
          signatoryRole: 'Physician',
          signedAt: '2026-04-02T09:00:00Z',
          contentHash: 'b'.repeat(64),
        },
      }),
    )
    expect(r.docStatus).toBe('amended')
    expect(r.relatesTo).toEqual([{ code: 'replaces', target: { reference: 'DocumentReference/cr1' } }])
    const seals = (r.extension ?? []).filter((e) => e.url === EXTENSION.reportSignature)
    expect(seals.map((s) => s.extension?.find((e) => e.url === 'signatureType')?.valueCode)).toEqual([
      'author',
      'cosigner',
    ])
  })
})

describe('attachmentToFhir — attachment → metadata-only DocumentReference', () => {
  it('metadata only: contentType/size/title/base64 hash, category, NO bytes', () => {
    const r = attachmentToFhir(attachment())
    expect(r.resourceType).toBe('DocumentReference')
    expect(r.category).toEqual([
      {
        coding: [
          {
            system: expect.stringContaining('attachment-category'),
            code: 'lab-result',
            display: 'Laboratory result',
          },
        ],
      },
    ])
    const att = (r.content as { attachment: Record<string, unknown> }[])[0].attachment
    expect(att.contentType).toBe('application/pdf')
    expect(att.size).toBe(12345)
    expect(att.title).toBe('Résultat NFS externe')
    expect(att.data).toBeUndefined() // bytes stay LOCAL to the workstation in v1 — never embedded
    expect(att.url).toBeUndefined()
    // hash = base64 of the raw SHA-256 bytes (32 bytes) → 44 base64 characters.
    expect(fromB64(att.hash as string)).toHaveLength(32)
  })
})

describe('buildPatientBundle — document inclusion', () => {
  it('appends clinical reports + attachments after the observations, as DocumentReference', () => {
    const bundle = buildPatientBundle(
      patient,
      [pregnancy],
      [encounter],
      [obs('poids', 'quantity', 60)],
      {
        reports: [report()],
        attachments: [attachment()],
      },
    )
    expect(bundle.entry.map((e) => e.resource.id)).toEqual(['p1', 'pg1', 'e1', 'o-poids', 'cr1', 'att1'])
    const docs = bundle.entry.filter((e) => e.resource.resourceType === 'DocumentReference')
    expect(docs).toHaveLength(2)
  })

  it('rejects a report / document belonging to another patient (structural reference)', () => {
    expect(() =>
      buildPatientBundle(patient, [], [], [], { reports: [report({ patientId: 'other' })] }),
    ).toThrow(/different patient/)
    expect(() =>
      buildPatientBundle(patient, [], [], [], { attachments: [attachment({ patientId: 'other' })] }),
    ).toThrow(/different patient/)
  })

  it('prunes context.encounter and relatesTo when the target is absent from the snapshot', () => {
    const bundle = buildPatientBundle(patient, [], [], [], {
      reports: [report({ encounterId: 'e-absente', supersedes: 'cr-absent' })],
      attachments: [attachment({ encounterId: 'e-absente' })],
    })
    const cr = bundle.entry.find((e) => e.resource.id === 'cr1')!
    expect(cr.resource.context).toBeUndefined()
    expect(cr.resource.relatesTo).toBeUndefined()
    const att = bundle.entry.find((e) => e.resource.id === 'att1')!
    expect(att.resource.context).toBeUndefined()
  })
})

/**
 * A `display` is the HUMAN reading of a code, and a machine receiver has no way to tell a fabricated
 * reading from a real one: `display: "SIEGE"` asserts that a clinician would recognise that word.
 */
describe('coded answer export — an unresolvable label is OMITTED, never fabricated', () => {
  interface Cc {
    text?: string
    coding?: { system?: string; code?: string; display?: string }[]
  }
  const presentation = { code: conceptToCodeable('presentation-foetale') }

  it('a known answer carries its French label, on the coding and on the text', () => {
    const cc = valueToFhir('code', 'SIEGE', presentation).valueCodeableConcept as Cc
    expect(cc.text).toBe('Siège')
    expect(cc.coding?.[0]).toMatchObject({ code: 'SIEGE', display: 'Siège' })
  })

  it('an answer absent from the value set carries NO display and NO text — the code alone', () => {
    const fhir = valueToFhir('code', 'CODE_QUI_A_DERIVE', presentation)
    const cc = fhir.valueCodeableConcept as Cc
    expect(cc.coding?.[0]?.code).toBe('CODE_QUI_A_DERIVE')
    expect(cc.coding?.[0]?.display).toBeUndefined()
    expect(cc.text).toBeUndefined()
    // Saying nothing costs nothing: FHIR makes both optional, and the value still round-trips.
    expect(fhirToValue('code', fhir)).toBe('CODE_QUI_A_DERIVE')
  })

  it('an unresolvable VALUE SET yields codes with no labels at all', () => {
    // `poids` carries no answerSet, so nothing about this coded value can be resolved.
    const cc = valueToFhir('code', 'SIEGE', { code: conceptToCodeable('poids') })
      .valueCodeableConcept as Cc
    expect(cc.coding?.[0]?.code).toBe('SIEGE')
    expect(cc.coding?.[0]?.display).toBeUndefined()
    expect(cc.text).toBeUndefined()
  })

  it('multi-answer text is all-or-nothing: one unresolvable answer withholds the whole text', () => {
    const dangers = { code: conceptToCodeable('signes-danger') }
    const mixed = valueToFhir('code', ['FIEVRE', 'SIGNE_INCONNU'], dangers).valueCodeableConcept as Cc
    // A PARTIAL text under-reports the observation: two danger signs would read as one. The codings
    // still carry both, so nothing is lost — only the invented summary is.
    expect(mixed.text).toBeUndefined()
    expect(mixed.coding?.map((c) => c.code)).toEqual(['FIEVRE', 'SIGNE_INCONNU'])

    const known = valueToFhir('code', ['FIEVRE', 'DYSPNEE'], dangers).valueCodeableConcept as Cc
    expect(known.text).toBe('Fièvre élevée, Difficulté à respirer / respiration rapide')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// The form dialect crosses the FHIR boundary (Questionnaire / QuestionnaireResponse), and the
// written IG profile (docs/fhir/conformance-profile.md) is pinned to the emitted meta.profile.
// ─────────────────────────────────────────────────────────────────────────────

/** Finds a `Questionnaire.item` (or `QuestionnaireResponse.item`) by linkId, depth-first. */
function findItem(items: unknown, linkId: string): Record<string, unknown> | undefined {
  for (const it of (items as Record<string, unknown>[] | undefined) ?? []) {
    if (it.linkId === linkId) return it
    const nested = findItem(it.item, linkId)
    if (nested) return nested
  }
  return undefined
}

/** A completed CPN response filled against the real CPN form, reused across the blocks below. */
const cpnResponse: FormResponse = {
  ...meta,
  id: 'fr-1',
  kind: 'FormResponse',
  patientId: 'p1',
  encounterId: 'e1',
  pregnancyId: 'pg1',
  formCode: CPN_FORM.code,
  formVersion: CPN_FORM.version,
  status: 'completed',
  answers: {
    poids: 62,
    'signes-danger': ['SAIGNEMENT_VAGINAL', 'CEPHALEES_SEVERES'],
    'conclusion-notes': 'RAS',
  },
}

describe('formDefinitionToFhir — FormDefinition → FHIR Questionnaire (#24)', () => {
  const q = formDefinitionToFhir(CPN_FORM)

  it('projects identity: versioned id, canonical url, name, title, draft status', () => {
    expect(q.resourceType).toBe('Questionnaire')
    expect(q.id).toBe('cpn-0.6.0-draft')
    expect(q.url).toBe(`${FHIR_BASE}/Questionnaire/cpn`)
    expect(q.version).toBe('0.6.0-draft')
    expect(q.name).toBe('cpn')
    expect(q.title).toBe('Consultation prénatale (CPN)')
    // A `-draft` version is a draft definition; a released version is active.
    expect(q.status).toBe('draft')
    expect(formDefinitionToFhir(VITALS_FORM).status).toBe('active')
  })

  it('derives item.type from the concept datatype, groups stay groups', () => {
    expect(findItem(q.item, 'poids')?.type).toBe('quantity')
    expect(findItem(q.item, 'signes-danger')?.type).toBe('choice')
    // string concept + textarea widget → FHIR `text` (multi-line), not `string`.
    expect(findItem(q.item, 'conclusion-notes')?.type).toBe('text')
    const group = (q.item as Record<string, unknown>[]).find((i) => i.linkId === 'g-general')
    expect(group?.type).toBe('group')
    expect(Array.isArray(group?.item)).toBe(true)
  })

  it('a coded field carries repeats + its value set as LOCAL answerOption codings', () => {
    const danger = findItem(q.item, 'signes-danger')!
    expect(danger.repeats).toBe(true)
    const options = danger.answerOption as { valueCoding: Record<string, unknown> }[]
    expect(options.length).toBeGreaterThan(1)
    const bleed = options.find((o) => o.valueCoding.code === 'SAIGNEMENT_VAGINAL')!
    expect(bleed.valueCoding.system).toBe(CODE_SYSTEM.valueSet)
    expect(bleed.valueCoding.display).toBe('Saignement vaginal')
    // A non-coded field never carries answerOption.
    expect(findItem(q.item, 'poids')?.answerOption).toBeUndefined()
  })

  it('carries enableWhen and calculatedExpression VERBATIM as namespaced extensions', () => {
    const hu = findItem(q.item, 'hauteur-uterine')!
    const enable = (hu.extension as { url: string; valueString: string }[]).find(
      (e) => e.url === EXTENSION.enableWhenExpression,
    )
    expect(enable?.valueString).toBe("$reponse['age-gestationnel-sa'] >= 12")
    const imc = findItem(q.item, 'imc')!
    expect(imc.readOnly).toBe(true)
    const calc = (imc.extension as { url: string; valueString: string }[]).find(
      (e) => e.url === EXTENSION.calculatedExpression,
    )
    expect(typeof calc?.valueString).toBe('string')
    expect(calc?.valueString.length).toBeGreaterThan(0)
  })

  it('marks required fields and links each field to its concept coding', () => {
    expect(findItem(q.item, 'poids')?.required).toBe(true)
    expect(findItem(q.item, 'taille')?.required).toBeUndefined()
    const codings = findItem(q.item, 'poids')?.code as { system: string; code: string }[]
    expect(codings.some((c) => c.system === CODE_SYSTEM.local && c.code === 'poids')).toBe(true)
  })
})

describe('formResponseToFhir — QuestionnaireResponse embedding the frozen snapshot (§10.4, #24)', () => {
  const qr = formResponseToFhir(cpnResponse, CPN_FORM)

  it('projects identity, status, subject/encounter and authored time', () => {
    expect(qr.resourceType).toBe('QuestionnaireResponse')
    expect(qr.id).toBe('fr-1')
    expect(qr.status).toBe('completed')
    expect(qr.subject).toEqual({ reference: 'Patient/p1' })
    expect(qr.encounter).toEqual({ reference: 'Encounter/e1' })
    expect(qr.authored).toBe('2026-04-01T10:05:00Z')
    expect(formResponseToFhir({ ...cpnResponse, status: 'in-progress' }, CPN_FORM).status).toBe(
      'in-progress',
    )
  })

  it('EMBEDS the definition snapshot with its version, referenced by fragment (version + snapshot)', () => {
    const contained = qr.contained as Record<string, unknown>[]
    expect(contained).toHaveLength(1)
    expect(contained[0].resourceType).toBe('Questionnaire')
    // BOTH halves of the snapshot: the frozen version...
    expect(contained[0].version).toBe('0.6.0-draft')
    // ...AND the full definition snapshot (byte-for-byte the projected definition).
    expect(contained[0]).toEqual(formDefinitionToFhir(CPN_FORM))
    // The response points at its own embedded snapshot — self-describing, no server needed.
    expect(qr.questionnaire).toBe(`#${contained[0].id}`)
  })

  it('projects answers by datatype: quantity, coded (one entry per selected code), string', () => {
    const poids = findItem(qr.item, 'poids')!.answer as { valueQuantity: unknown }[]
    expect(poids[0].valueQuantity).toEqual({
      value: 62,
      unit: 'kg',
      system: EXTERNAL_SYSTEM.ucum,
      code: 'kg',
    })
    const danger = findItem(qr.item, 'signes-danger')!.answer as {
      valueCoding: Record<string, unknown>
    }[]
    expect(danger.map((a) => a.valueCoding.code)).toEqual(['SAIGNEMENT_VAGINAL', 'CEPHALEES_SEVERES'])
    expect(danger[0].valueCoding.system).toBe(CODE_SYSTEM.valueSet)
    expect(danger[0].valueCoding.display).toBe('Saignement vaginal')
    const notes = findItem(qr.item, 'conclusion-notes')!.answer as { valueString: string }[]
    expect(notes[0].valueString).toBe('RAS')
  })

  it('keeps an answer whose linkId is absent from the definition (lossless, never dropped)', () => {
    const orphan = formResponseToFhir(
      { ...cpnResponse, answers: { 'gone-in-v2': 'legacy value' } },
      CPN_FORM,
    )
    const item = findItem(orphan.item, 'gone-in-v2') as { answer: { valueString: string }[] }
    expect(item.answer[0].valueString).toBe('legacy value')
  })
})

describe('buildPatientBundle — filled forms → Questionnaire + QuestionnaireResponse entries (#24)', () => {
  it('emits ONE standalone Questionnaire per distinct definition + one response each', () => {
    const second: FormResponse = { ...cpnResponse, id: 'fr-2' }
    const bundle = buildPatientBundle(patient, [pregnancy], [encounter], [], {
      forms: [
        { response: cpnResponse, definition: CPN_FORM },
        { response: second, definition: CPN_FORM },
      ],
    })
    const types = bundle.entry.map((e) => e.resource.resourceType)
    // The shared definition is deduped to a single Questionnaire; each response gets its own entry.
    expect(types.filter((t) => t === 'Questionnaire')).toHaveLength(1)
    expect(types.filter((t) => t === 'QuestionnaireResponse')).toHaveLength(2)
    const q = bundle.entry.find((e) => e.resource.resourceType === 'Questionnaire')!
    expect(q.request.url).toBe('Questionnaire/cpn-0.6.0-draft')
  })

  it('rejects a form response belonging to another patient (structural, fail loud)', () => {
    expect(() =>
      buildPatientBundle(patient, [], [], [], {
        forms: [{ response: { ...cpnResponse, patientId: 'other' }, definition: CPN_FORM }],
      }),
    ).toThrow(/different patient/)
  })

  it('prunes the response encounter link when the visit is absent from the snapshot', () => {
    const bundle = buildPatientBundle(patient, [], [], [], {
      forms: [{ response: cpnResponse, definition: CPN_FORM }],
    })
    const qr = bundle.entry.find((e) => e.resource.resourceType === 'QuestionnaireResponse')!.resource
    expect(qr.encounter).toBeUndefined()
  })
})

describe('IG profile ↔ written conformance profile stay in lockstep (#24)', () => {
  const doc = readFileSync(
    fileURLToPath(new URL('../../../../docs/fhir/conformance-profile.md', import.meta.url)),
    'utf8',
  )

  function listedResourceTypes(marker: 'resources' | 'deferred'): Set<string> {
    const start = `fhir-profile:${marker}-start`
    const end = `fhir-profile:${marker}-end`
    const region = doc.split(start)[1]?.split(end)[0]
    if (!region) throw new Error(`missing ${start}/${end} markers in conformance-profile.md`)
    return new Set([...region.matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1]))
  }

  it('each bundle emits the exact profile URI the document quotes', () => {
    const patientProfile = buildPatientBundle(patient, [], [], []).meta.profile[0]
    const encounterProfile = buildEncounterBundle(encounter, []).meta.profile[0]
    // Code SSOT: the emitted URI is igProfileUri() over the profile name.
    expect(patientProfile).toBe(igProfileUri(IG_PROFILE_NAME.patientRecord))
    expect(encounterProfile).toBe(igProfileUri(IG_PROFILE_NAME.cpnEncounter))
    // Document consistency: the written profile quotes those exact strings — code and doc cannot drift.
    expect(doc).toContain(patientProfile)
    expect(doc).toContain(encounterProfile)
  })

  it('listed resource types and the projection agree both ways (no phantom listing, no silent emit)', () => {
    const mother: Patient = {
      ...patient,
      id: 'p-mother',
      readableId: 'CSK-2600002Y',
      family: 'Diallo',
      given: ['Aïssata'],
      familyNormalized: 'diallo',
      givenNormalized: 'aissata',
      familyPhonetic: 'D400',
    }
    const covered: Patient = {
      ...patient,
      coverage: { type: 'amo', payer: 'CANAM', memberId: 'AMO-1' },
    }
    const allergy: AllergyIntolerance = {
      ...meta,
      id: 'alg-1',
      kind: 'AllergyIntolerance',
      patientId: 'p1',
      allergenCode: 'PENICILLINE',
      allergenLabel: 'Pénicilline',
      category: 'medication',
      clinicalStatus: 'active',
      verificationStatus: 'confirmed',
      recordedAt: '2026-04-01T10:00:00Z',
      recordedBy: 'u',
    }
    const rx = {
      ...meta,
      id: 'rx-1',
      kind: 'Prescription' as const,
      patientId: 'p1',
      encounterId: 'e1',
      prescriberId: 'u1',
      prescribedAt: '2026-04-01T10:00:00Z',
      status: 'active' as const,
      lines: [{ label: 'Amoxicilline', dosage: '1g x3', quantity: 21, code: 'AMOX-500' }],
    }
    const dispense = {
      ...meta,
      id: 'mv-1',
      kind: 'StockMovement' as const,
      stockItemId: 'stk-1',
      type: 'dispense' as const,
      delta: -7,
      at: '2026-04-01T11:00:00Z',
      patientId: 'p1',
      prescriptionId: 'rx-1',
      prescriptionLineIndex: 0,
    }
    const consent = {
      ...meta,
      id: 'c-1',
      kind: 'Consent' as const,
      patientId: 'p1',
      purpose: 'research' as const,
      decision: 'permit' as const,
      effectiveDate: '2026-04-01T08:00:00Z',
    }
    const condition = {
      ...meta,
      id: 'cond-1',
      kind: 'Condition' as const,
      patientId: 'p1',
      encounterId: 'e1',
      code: 'HTA-ESSENTIELLE',
      label: 'Hypertension essentielle',
      clinicalStatus: 'active' as const,
      recordedAt: '2026-04-01T10:00:00Z',
      isPrimary: true,
    }
    const procedure = {
      ...meta,
      id: 'proc-1',
      kind: 'Procedure' as const,
      patientId: 'p1',
      encounterId: 'e1',
      code: 'ACT-1',
      label: 'Pansement',
      category: 'nursing' as const,
      status: 'completed' as const,
      performedAt: '2026-04-01T10:20:00Z',
    }
    const dose = {
      ...meta,
      id: 'im-1',
      kind: 'Immunization' as const,
      patientId: 'p1',
      status: 'completed' as const,
      administeredAt: '2026-04-01T10:00:00Z',
      vaccineCode: 'VAC-BCG',
      label: 'BCG',
    }
    const external = {
      ...meta,
      id: 'ms-1',
      kind: 'MedicationStatement' as const,
      patientId: 'p1',
      status: 'active' as const,
      recordedAt: '2026-04-01T10:00:00Z',
      source: 'traditional' as const,
      label: 'Tisane de kinkéliba',
      recordedBy: 'u1',
    }
    const appointment = {
      ...meta,
      id: 'ap1',
      kind: 'Appointment' as const,
      patientId: 'p1',
      programId: 'cpn',
      scheduledStart: '2026-06-01T09:00:00Z',
      status: 'booked' as const,
    }
    const invoice = {
      ...meta,
      id: 'inv1',
      kind: 'Invoice' as const,
      patientId: 'p1',
      readableId: 'INV-26-0001',
      currency: 'XOF' as const,
      status: 'issued' as const,
      issuedAt: '2026-06-01T10:00:00Z',
      lines: [
        {
          label: 'Consultation',
          category: 'consultation' as const,
          unitPriceXof: 2000,
          quantity: 1,
        },
      ],
    }

    const bundle = buildPatientBundle(
      covered,
      [pregnancy],
      [encounter],
      [obs('poids', 'quantity', 60)],
      {
        mother,
        allergies: [allergy],
        reports: [report()],
        attachments: [attachment()],
        appointments: [appointment],
        invoices: [invoice],
        procedures: [procedure],
        immunizations: [dose],
        conditions: [condition],
        prescriptions: [rx],
        medicationStatements: [external],
        stockMovements: [dispense],
        consents: [consent],
        forms: [{ response: cpnResponse, definition: CPN_FORM }],
      },
    )
    const emitted = new Set(bundle.entry.map((e) => e.resource.resourceType))
    emitted.add('Bundle')
    const listed = listedResourceTypes('resources')
    const deferred = listedResourceTypes('deferred')

    for (const type of emitted) expect([...listed]).toContain(type)
    for (const type of listed) expect([...emitted]).toContain(type)
    for (const type of deferred) expect([...listed]).not.toContain(type)
    expect(deferred.size).toBe(0)
  })
})

describe('buildPatientBundle — a revised prescription (#279)', () => {
  const rx = (id: string, over: Record<string, unknown> = {}) => ({
    ...meta,
    id,
    kind: 'Prescription' as const,
    patientId: 'p1',
    prescriberId: 'u',
    prescribedAt: '2026-04-01T10:00:00Z',
    status: 'active' as const,
    lines: [{ label: 'Paracétamol 500 mg', dosage: '1 cp x3/j' }],
    ...over,
  })
  const requests = (bundle: ReturnType<typeof buildPatientBundle>) =>
    bundle.entry
      .map((e) => e.resource as Record<string, unknown>)
      .filter((r) => r.resourceType === 'MedicationRequest')

  it('stops the replaced prescription and links the revision to it', () => {
    const bundle = buildPatientBundle(patient, [], [], [], {
      prescriptions: [rx('rx-old'), rx('rx-new', { supersedes: 'rx-old' })],
    })
    const byId = new Map(requests(bundle).map((r) => [r.id, r]))
    expect(byId.get('rx-old-0')?.status).toBe('stopped')
    expect(byId.get('rx-new-0')?.status).toBe('active')
    expect(byId.get('rx-new-0')?.priorPrescription).toEqual({
      reference: 'MedicationRequest/rx-old-0',
    })
  })

  it('drops the link when the replaced prescription is not in the bundle', () => {
    const bundle = buildPatientBundle(patient, [], [], [], {
      prescriptions: [rx('rx-new', { supersedes: 'rx-old' })],
    })
    expect(requests(bundle)[0].priorPrescription).toBeUndefined()
  })
})
