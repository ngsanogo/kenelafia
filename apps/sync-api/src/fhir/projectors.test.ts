import { describe, expect, it } from 'vitest'
import {
  appointmentIncludedInFhirExport,
  documentReferenceId,
  isOwnedCoding,
  parseMedicationRequestId,
  patientToFhir,
  projectEntityToFhir,
} from './projectors.js'
import type { Appointment, Patient } from '@kenelafia/domain/entities'
import { CODE_SYSTEM, EXTERNAL_SYSTEM } from '@kenelafia/domain/fhir/namespace'

const base = { siteId: 's', version: 1, updatedAt: '2026-01-01T00:00:00.000Z', updatedAtHlc: '1:1:d' }

describe('fhir projectors', () => {
  it('maps Patient', () => {
    const p = {
      kind: 'Patient' as const,
      id: 'p1',
      readableId: 'R1',
      family: 'A',
      given: ['B'],
      gender: 'male' as const,
      birthDate: '2000-01-01',
      birthDatePrecision: 'day' as const,
      birthDateEstimated: false,
      phone: '+22300700000',
      deceasedBoolean: true,
      active: false,
      ...base,
    }
    const fhir = patientToFhir(p as unknown as Patient)
    expect(fhir.resourceType).toBe('Patient')
    expect(fhir.telecom).toEqual([{ system: 'phone', value: '+22300700000' }])
    expect(fhir.deceasedBoolean).toBe(true)
    expect(fhir.active).toBe(false)
    expect((fhir.extension ?? []).some((e) => e.url.endsWith('/site-id'))).toBe(true)
  })

  it('skips unlinked appointments', () => {
    const a = {
      kind: 'Appointment' as const,
      id: 'a1',
      patientId: 'p1',
      programId: 'gp',
      scheduledStart: '2026-01-01T09:00:00',
      status: 'booked' as const,
      ...base,
    }
    expect(appointmentIncludedInFhirExport(a as unknown as Appointment)).toBe(false)
    expect(projectEntityToFhir('Appointment', a as unknown as Record<string, unknown>)).toEqual([])
  })

  it('maps exported Appointment with participants and end', () => {
    const a = {
      kind: 'Appointment' as const,
      id: 'a2',
      patientId: 'p1',
      practitionerId: 'u1',
      programId: 'gp',
      scheduledStart: '2026-01-01T09:00:00',
      scheduledEnd: '2026-01-01T09:30:00',
      status: 'completed' as const,
      encounterId: 'e1',
      ...base,
    }
    expect(appointmentIncludedInFhirExport(a as unknown as Appointment)).toBe(true)
    const [fhir] = projectEntityToFhir('Appointment', a)
    expect(fhir).toMatchObject({
      resourceType: 'Appointment',
      // FHIR R4 has no `completed` appointment: the workstation's mapping says `fulfilled`.
      status: 'fulfilled',
      start: a.scheduledStart,
      end: a.scheduledEnd,
    })
    expect(fhir.participant).toEqual([
      { actor: { reference: 'Patient/p1' }, status: 'accepted' },
      { actor: { reference: 'Practitioner/u1' }, status: 'accepted' },
    ])
  })

  it('maps Encounter class and type', () => {
    const e = {
      kind: 'Encounter' as const,
      id: 'e1',
      patientId: 'p1',
      type: { coding: [{ system: CODE_SYSTEM.local, code: 'CPN1' }], text: 'CPN1' },
      status: 'finished' as const,
      periodStart: '2026-01-01T08:00:00Z',
      periodEnd: '2026-01-02T08:00:00Z',
      ...base,
    }
    const [fhir] = projectEntityToFhir('Encounter', e)
    expect(fhir.class).toEqual({
      system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
      code: 'AMB',
    })
    expect(fhir.type).toEqual([{ coding: e.type.coding, text: 'CPN1' }])
  })

  it('maps Procedure with code, body site, encounter, and performed time', () => {
    const proc = {
      kind: 'Procedure' as const,
      id: 'pr1',
      patientId: 'p1',
      status: 'completed' as const,
      performedAt: '2026-01-01T10:00:00Z',
      encounterId: 'e1',
      code: 'ACT-1',
      label: 'Suture',
      category: 'minor-surgery' as const,
      bodySite: 'forearm',
      ...base,
    }
    const [fhir] = projectEntityToFhir('Procedure', proc)
    expect(fhir).toMatchObject({
      status: 'completed',
      performedDateTime: proc.performedAt,
      encounter: { reference: 'Encounter/e1' },
    })
    expect(fhir.code).toEqual({
      coding: [{ system: CODE_SYSTEM.procedure, code: 'ACT-1', display: 'Suture' }],
      text: 'Suture',
    })
    expect(fhir.category).toEqual({
      coding: [{ system: CODE_SYSTEM.procedureCategory, code: 'minor-surgery' }],
    })
    expect(fhir.bodySite).toEqual([{ text: 'forearm' }])
  })

  it('maps AllergyIntolerance from allergen fields', () => {
    const allergy = {
      kind: 'AllergyIntolerance' as const,
      id: 'al1',
      patientId: 'p1',
      encounterId: 'e1',
      allergenCode: 'PEN',
      allergenLabel: 'Penicillin',
      category: 'medication' as const,
      clinicalStatus: 'active' as const,
      verificationStatus: 'confirmed' as const,
      recordedAt: '2026-01-01T11:00:00Z',
      recordedBy: 'u1',
      ...base,
    }
    const [fhir] = projectEntityToFhir('AllergyIntolerance', allergy)
    expect(fhir.code).toEqual({
      coding: [{ system: CODE_SYSTEM.allergen, code: 'PEN', display: 'Penicillin' }],
      text: 'Penicillin',
    })
    expect(fhir.category).toEqual(['medication'])
    const [other] = projectEntityToFhir('AllergyIntolerance', { ...allergy, category: 'other' })
    expect(other).not.toHaveProperty('category')
    expect(fhir.recordedDate).toBe(allergy.recordedAt)
    expect(fhir.encounter).toEqual({ reference: 'Encounter/e1' })
    expect(fhir.patient).toEqual({ reference: 'Patient/p1' })
  })

  it('maps Prescription lines to MedicationRequest resources', () => {
    const rx = {
      kind: 'Prescription' as const,
      id: 'rx1',
      patientId: 'p1',
      encounterId: 'e1',
      prescriberId: 'u1',
      prescribedAt: '2026-01-01T12:00:00Z',
      status: 'active' as const,
      lines: [
        { label: 'Paracetamol 500 mg', dosage: '1 cp x3/j', code: 'MED-1', dci: 'paracetamol' },
        { label: 'Free text drug', dosage: 'as directed' },
      ],
      ...base,
    }
    const fhir = projectEntityToFhir('Prescription', rx)
    expect(fhir).toHaveLength(2)
    expect(fhir[0]).toMatchObject({
      resourceType: 'MedicationRequest',
      id: 'rx1-0',
      status: 'active',
      authoredOn: rx.prescribedAt,
      encounter: { reference: 'Encounter/e1' },
      requester: { reference: 'Practitioner/u1' },
    })
    expect(fhir[0].medicationCodeableConcept).toEqual({
      coding: [{ system: CODE_SYSTEM.medication, code: 'MED-1', display: 'paracetamol' }],
      text: 'Paracetamol 500 mg',
    })
    expect(fhir[1].medicationCodeableConcept).toEqual({ text: 'Free text drug' })
  })

  it('marks a replaced prescription stopped and links a revision to what it replaces', () => {
    const rx = {
      kind: 'Prescription' as const,
      id: 'rx1',
      patientId: 'p1',
      prescriberId: 'u1',
      prescribedAt: '2026-01-01T12:00:00Z',
      status: 'active' as const,
      lines: [{ label: 'Paracetamol 500 mg', dosage: '1 cp x3/j' }],
      ...base,
    }
    expect(projectEntityToFhir('Prescription', rx)[0].status).toBe('active')
    const replaced = projectEntityToFhir('Prescription', rx, {
      supersededPrescriptionIds: new Set(['rx1']),
    })
    expect(replaced[0].status).toBe('stopped')
    const revision = projectEntityToFhir('Prescription', { ...rx, id: 'rx2', supersedes: 'rx1' })
    expect(revision[0].priorPrescription).toEqual({ reference: 'MedicationRequest/rx1-0' })
    // A completed or cancelled prescription keeps its own status whatever replaced it.
    const done = projectEntityToFhir(
      'Prescription',
      { ...rx, status: 'completed' as const },
      {
        supersededPrescriptionIds: new Set(['rx1']),
      },
    )
    expect(done[0].status).toBe('completed')
  })

  it('namespaces DocumentReference ids', () => {
    expect(documentReferenceId('ClinicalReport', 'uuid-1')).toBe('cr-uuid-1')
    expect(documentReferenceId('Attachment', 'uuid-2')).toBe('att-uuid-2')
    const report = {
      kind: 'ClinicalReport' as const,
      id: 'uuid-1',
      patientId: 'p1',
      authorId: 'u1',
      authorName: 'Dr A',
      title: 'Report',
      narrative: 'Hello',
      status: 'final' as const,
      ...base,
    }
    const [cr] = projectEntityToFhir('ClinicalReport', report)
    expect(cr.id).toBe('cr-uuid-1')
    expect(cr).toMatchObject({ status: 'current', docStatus: 'final' })
    const [draft] = projectEntityToFhir('ClinicalReport', { ...report, status: 'draft' })
    expect(draft.docStatus).toBe('preliminary')
    const [amended] = projectEntityToFhir('ClinicalReport', { ...report, supersedes: 'uuid-0' })
    expect(amended.docStatus).toBe('amended')
    const att = {
      kind: 'Attachment' as const,
      id: 'uuid-2',
      patientId: 'p1',
      contentType: 'image/jpeg',
      filename: 'x.jpg',
      sizeBytes: 1,
      storageKey: 'k',
      ...base,
    }
    const [attFhir] = projectEntityToFhir('Attachment', att)
    expect(attFhir.id).toBe('att-uuid-2')
    expect(attFhir.status).toBe('current')
  })

  it('splits a MedicationRequest id back into its prescription and line', () => {
    expect(parseMedicationRequestId('6f1c2b8e-3d4a-4e5f-9a0b-1c2d3e4f5a6b-2')).toEqual({
      prescriptionId: '6f1c2b8e-3d4a-4e5f-9a0b-1c2d3e4f5a6b',
      lineIndex: 2,
    })
    expect(parseMedicationRequestId('no-index-here')).toBeNull()
  })
})

/**
 * §7 — a candidate mapping crosses a workstation export only when the signed clinical pack is
 * approved. The server cannot see that verdict, so these pin that it emits none.
 */
describe('fhir projectors — candidate codings never leave the server', () => {
  const CANDIDATE_SYSTEMS = [
    EXTERNAL_SYSTEM.icd10,
    EXTERNAL_SYSTEM.loinc,
    EXTERNAL_SYSTEM.cvx,
    EXTERNAL_SYSTEM.ichi,
    EXTERNAL_SYSTEM.snomed,
  ]

  it('treats every external mapping system as not owned, and the local systems as owned', () => {
    for (const system of CANDIDATE_SYSTEMS) expect(isOwnedCoding({ system })).toBe(false)
    for (const system of Object.values(CODE_SYSTEM)) expect(isOwnedCoding({ system })).toBe(true)
  })

  it('emits a Condition with its local code and no ICD-10, whatever the stored annotation', () => {
    const [fhir] = projectEntityToFhir('Condition', {
      kind: 'Condition',
      id: 'c1',
      patientId: 'p1',
      encounterId: 'e1',
      clinicalStatus: 'active',
      verificationStatus: 'confirmed',
      recordedAt: '2026-01-01T10:00:00Z',
      onsetDate: '2025-06-01',
      code: 'HTA',
      label: 'Hypertension',
      icd10: 'U99.0',
      isPrimary: false,
      ...base,
    })
    expect(fhir.code).toEqual({
      coding: [{ system: CODE_SYSTEM.local, code: 'HTA', display: 'Hypertension' }],
      text: 'Hypertension',
    })
    expect(JSON.stringify(fhir)).not.toContain('U99.0')
    expect(JSON.stringify(fhir)).not.toContain(EXTERNAL_SYSTEM.icd10)
    // A resolved problem must read as resolved: the clinical status always leaves.
    expect(fhir).toMatchObject({
      clinicalStatus: { coding: [{ code: 'active' }] },
      verificationStatus: { coding: [{ code: 'confirmed' }] },
      category: [{ coding: [{ code: 'problem-list-item' }] }],
      recordedDate: '2026-01-01T10:00:00Z',
      onsetDateTime: '2025-06-01',
      encounter: { reference: 'Encounter/e1' },
    })
  })

  it('drops the external codings a stored Observation or Encounter carries, keeping the local one', () => {
    const external = [
      { system: EXTERNAL_SYSTEM.loinc, code: '8480-6' },
      { system: EXTERNAL_SYSTEM.icd10, code: 'U98.0' },
    ]
    const [obs] = projectEntityToFhir('Observation', {
      kind: 'Observation',
      id: 'o1',
      patientId: 'p1',
      status: 'final',
      code: { coding: [{ system: CODE_SYSTEM.local, code: 'TAS' }, ...external], text: 'TAS' },
      valueType: 'quantity',
      value: 120,
      effectiveDateTime: '2026-01-01T10:00:00Z',
      ...base,
    })
    expect(obs.code).toEqual({ coding: [{ system: CODE_SYSTEM.local, code: 'TAS' }], text: 'TAS' })
    const [enc] = projectEntityToFhir('Encounter', {
      kind: 'Encounter',
      id: 'e1',
      patientId: 'p1',
      type: { coding: [{ system: CODE_SYSTEM.encounterType, code: 'CPN1' }, ...external] },
      status: 'finished',
      periodStart: '2026-01-01T08:00:00Z',
      ...base,
    })
    expect(enc.type).toEqual([{ coding: [{ system: CODE_SYSTEM.encounterType, code: 'CPN1' }] }])
    for (const resource of [obs, enc]) {
      expect(JSON.stringify(resource)).not.toContain('8480-6')
      expect(JSON.stringify(resource)).not.toContain('U98.0')
    }
  })

  it('carries the allergy criticality and reaction a reader acts on', () => {
    const [fhir] = projectEntityToFhir('AllergyIntolerance', {
      kind: 'AllergyIntolerance',
      id: 'al2',
      patientId: 'p1',
      allergenCode: 'PEN',
      allergenLabel: 'Penicillin',
      category: 'medication',
      clinicalStatus: 'active',
      verificationStatus: 'confirmed',
      criticality: 'high',
      reaction: 'anaphylaxis',
      reactionSeverity: 'severe',
      recordedAt: '2026-01-01T11:00:00Z',
      recordedBy: 'u1',
      ...base,
    })
    expect(fhir).toMatchObject({
      criticality: 'high',
      reaction: [{ manifestation: [{ text: 'anaphylaxis' }], severity: 'severe' }],
    })
  })
})
