import { describe, expect, it } from 'vitest'
import type { MedicationStatement } from '@kenelafia/domain/entities'
import { CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import { medicationStatementToFhir } from './resources'

const statement: MedicationStatement = {
  siteId: 'site-1',
  originDeviceId: 'device-1',
  version: 1,
  createdAt: '2026-12-11T10:00:00.000Z',
  createdBy: 'user-1',
  createdDevice: 'device-1',
  updatedAt: '2026-12-11T10:00:00.000Z',
  updatedBy: 'user-1',
  updatedDevice: 'device-1',
  updatedAtHlc: '000000000000000:00000:device-1',
  deletedAt: null,
  del: 0,
  schemaVersion: 1,
  id: 'ms-1',
  kind: 'MedicationStatement',
  patientId: 'p1',
  status: 'active',
  recordedAt: '2026-12-11T10:00:00.000Z',
  source: 'other-prescriber',
  label: 'Ibuprofène comprimé 400 mg',
  code: 'IBUP-400',
  dci: 'Ibuprofène',
  dosage: '1 comprimé le soir',
  sourceDetail: 'Clinique B',
  recordedBy: 'user-1',
  encounterId: 'e1',
}

describe('medicationStatementToFhir', () => {
  it('reports what is taken, coded by catalogue and source, never as an order', () => {
    const res = medicationStatementToFhir(statement)
    expect(res).toMatchObject({
      resourceType: 'MedicationStatement',
      id: 'ms-1',
      status: 'active',
      category: {
        coding: [{ system: CODE_SYSTEM.medicationStatementSource, code: 'other-prescriber' }],
      },
      medicationCodeableConcept: {
        coding: [{ system: CODE_SYSTEM.medication, code: 'IBUP-400', display: 'Ibuprofène' }],
        text: 'Ibuprofène comprimé 400 mg',
      },
      subject: { reference: 'Patient/p1' },
      dateAsserted: '2026-12-11T10:00:00.000Z',
      dosage: [{ text: '1 comprimé le soir' }],
      note: [{ text: 'Clinique B' }],
      context: { reference: 'Encounter/e1' },
    })
    expect(res).not.toHaveProperty('intent')
  })

  it('leaves out what was not said, and a free name has no coding', () => {
    const res = medicationStatementToFhir({
      ...statement,
      status: 'entered-in-error',
      source: 'traditional',
      label: 'Tisane de kinkéliba',
      code: undefined,
      dci: undefined,
      dosage: undefined,
      sourceDetail: undefined,
      encounterId: undefined,
    })
    expect(res.status).toBe('entered-in-error')
    expect(res.medicationCodeableConcept).toEqual({ text: 'Tisane de kinkéliba' })
    expect(res).not.toHaveProperty('dosage')
    expect(res).not.toHaveProperty('note')
    expect(res).not.toHaveProperty('context')
  })
})
