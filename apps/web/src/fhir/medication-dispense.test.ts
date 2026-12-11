import { describe, expect, it } from 'vitest'
import type { MedicationLine, Prescription, StockMovement } from '@kenelafia/domain/entities'
import { medicationDispenseToFhir, medicationRequestId, prescriptionToFhir } from './resources'

const meta = {
  siteId: 'site-1',
  originDeviceId: 'device-1',
  version: 1,
  createdAt: '2026-08-13T10:00:00.000Z',
  createdBy: 'user-1',
  createdDevice: 'device-1',
  updatedAt: '2026-08-13T10:00:00.000Z',
  updatedBy: 'user-1',
  updatedDevice: 'device-1',
  updatedAtHlc: '000000000000000:00000:device-1',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

const line: MedicationLine = {
  code: 'AMOX-500',
  label: 'Amoxicilline 500 mg',
  dci: 'Amoxicilline',
  dosage: '1 gélule x3/j',
  quantity: 21,
}

function prescription(over: Partial<Prescription> = {}): Prescription {
  return {
    ...meta,
    id: 'rx-1',
    kind: 'Prescription',
    patientId: 'pat-1',
    prescriberId: 'user-1',
    prescribedAt: '2026-08-13T09:00:00.000Z',
    status: 'active',
    lines: [line],
    ...over,
  }
}

function movement(over: Partial<StockMovement> = {}): StockMovement {
  return {
    ...meta,
    id: 'mv-1',
    kind: 'StockMovement',
    stockItemId: 'stk-1',
    type: 'dispense',
    delta: -7,
    at: '2026-08-13T11:00:00.000Z',
    patientId: 'pat-1',
    prescriptionId: 'rx-1',
    prescriptionLineIndex: 0,
    batchNumber: 'LOT-A',
    expiryDate: '2027-01-01',
    ...over,
  }
}

describe('medicationRequestId', () => {
  it('matches prescriptionToFhir line ids', () => {
    const [mr] = prescriptionToFhir(prescription())
    expect(mr.id).toBe(medicationRequestId('rx-1', 0))
  })
})

describe('medicationDispenseToFhir', () => {
  it('projects a linked dispense with the profile mandatory set', () => {
    const res = medicationDispenseToFhir(movement(), line)
    expect(res).toMatchObject({
      resourceType: 'MedicationDispense',
      id: 'mv-1',
      status: 'completed',
      subject: { reference: 'Patient/pat-1' },
      authorizingPrescription: [{ reference: 'MedicationRequest/rx-1-0' }],
      quantity: { value: 7 },
      whenHandedOver: '2026-08-13T11:00:00.000Z',
      lotNumber: 'LOT-A',
      expirationDate: '2027-01-01',
    })
    expect(res?.medicationCodeableConcept).toEqual({
      coding: [{ system: expect.any(String), code: 'AMOX-500', display: 'Amoxicilline' }],
      text: 'Amoxicilline 500 mg',
    })
  })

  it('refuses inventory outs and unlinked dispenses (no phantom MedicationDispense)', () => {
    expect(medicationDispenseToFhir(movement({ type: 'out' }), line)).toBeNull()
    expect(medicationDispenseToFhir(movement({ prescriptionId: undefined }), line)).toBeNull()
    expect(medicationDispenseToFhir(movement({ prescriptionLineIndex: undefined }), line)).toBeNull()
    expect(medicationDispenseToFhir(movement({ patientId: undefined }), line)).toBeNull()
    expect(medicationDispenseToFhir(movement({ delta: 0 }), line)).toBeNull()
  })
})
