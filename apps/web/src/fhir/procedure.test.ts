import { describe, expect, it } from 'vitest'
import { procedureToFhir } from './resources'
import { CODE_SYSTEM, EXTERNAL_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import type { Procedure } from '@kenelafia/domain/entities'

const base: Procedure = {
  id: 'proc-1',
  kind: 'Procedure',
  siteId: 'site-1',
  originDeviceId: 'dev-1',
  version: 1,
  createdAt: '2026-07-20T09:00:00.000Z',
  createdBy: 'user-1',
  createdDevice: 'dev-1',
  updatedAt: '2026-07-20T09:00:00.000Z',
  updatedBy: 'user-1',
  updatedDevice: 'dev-1',
  updatedAtHlc: '1',
  deletedAt: null,
  del: 0,
  schemaVersion: 1,
  patientId: 'pat-1',
  status: 'completed',
  performedAt: '2026-07-20T09:00:00.000Z',
  code: 'ACT-CESARIENNE',
  label: 'Césarienne',
  category: 'surgery',
}

describe('procedureToFhir', () => {
  it('emits a Procedure with the local code system and the frozen label', () => {
    const r = procedureToFhir(base)
    expect(r.resourceType).toBe('Procedure')
    expect(r.status).toBe('completed')
    expect(r.code).toMatchObject({
      coding: [{ system: CODE_SYSTEM.procedure, code: 'ACT-CESARIENNE', display: 'Césarienne' }],
      text: 'Césarienne',
    })
    expect(r.subject).toMatchObject({ reference: 'Patient/pat-1' })
    expect(r.performedDateTime).toBe('2026-07-20T09:00:00.000Z')
  })

  it('omits the encounter reference entirely when the act has no consultation', () => {
    // Omit the key entirely — `encounter: undefined` would serialise as a dangling reference.
    expect('encounter' in procedureToFhir(base)).toBe(false)
    expect(procedureToFhir({ ...base, encounterId: 'enc-9' }).encounter).toMatchObject({
      reference: 'Encounter/enc-9',
    })
  })

  it('carries the indication as an ICD-10 reasonCode', () => {
    const r = procedureToFhir({ ...base, indicationCode: 'U97.0' })
    expect(r.reasonCode).toEqual([{ coding: [{ system: EXTERNAL_SYSTEM.icd10, code: 'U97.0' }] }])
  })

  it('carries laterality on the body site so a plain receiver still reads the site', () => {
    expect(procedureToFhir({ ...base, bodySite: 'Genou', laterality: 'left' }).bodySite).toEqual([
      { text: 'Genou (left)' },
    ])
    expect(procedureToFhir({ ...base, laterality: 'bilateral' }).bodySite).toEqual([
      { text: 'bilateral' },
    ])
  })

  it('does NOT carry an ICHI code, because the catalogue holds none yet', () => {
    // No ICHI until a published catalogue is clinician-validated (§7).
    const coding = (procedureToFhir(base).code as { coding: { system: string }[] }).coding
    expect(coding.some((c) => c.system === EXTERNAL_SYSTEM.ichi)).toBe(false)
  })
})
