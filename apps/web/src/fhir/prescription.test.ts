import { describe, expect, it } from 'vitest'
import type { MedicationRoute, Prescription } from '@kenelafia/domain/entities'
import { CODE_SYSTEM, EXTERNAL_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import { prescriptionStatusToFhir, prescriptionToFhir } from './resources'

interface Coding {
  system: string
  code: string
  display?: string
}
const dosageOf = (mr: Record<string, unknown>) => (mr.dosageInstruction as Record<string, unknown>[])[0]

function prescription(over: Partial<Prescription> = {}): Prescription {
  return {
    id: 'rx-1',
    kind: 'Prescription',
    siteId: 'site-1',
    originDeviceId: 'device-1',
    version: 3,
    createdAt: '2026-07-13T10:00:00.000Z',
    createdBy: 'user-1',
    createdDevice: 'device-1',
    updatedAt: '2026-07-13T10:00:00.000Z',
    updatedBy: 'user-1',
    updatedDevice: 'device-1',
    updatedAtHlc: '000000000000000:00000:device-1',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    patientId: 'pat-1',
    encounterId: 'enc-1',
    prescriberId: 'user-1',
    prescribedAt: '2026-07-13T10:00:00.000Z',
    status: 'active',
    lines: [
      {
        code: 'AMOX-500',
        label: 'Amoxicilline 500 mg',
        dci: 'Amoxicilline',
        dosage: '1 gélule x3/j',
        route: 'oral',
        durationDays: 7,
        quantity: 21,
      },
    ],
    ...over,
  }
}

describe('prescriptionStatusToFhir', () => {
  it('maps our status 1:1 to a FHIR MedicationRequest status', () => {
    expect(prescriptionStatusToFhir('active')).toBe('active')
    expect(prescriptionStatusToFhir('completed')).toBe('completed')
    expect(prescriptionStatusToFhir('cancelled')).toBe('cancelled')
  })
})

describe('prescriptionToFhir', () => {
  it('emits one MedicationRequest per line with stable per-line ids', () => {
    const two = prescription({
      lines: [
        { label: 'A', dosage: '1/j' },
        { label: 'B', dosage: '2/j' },
      ],
    })
    const out = prescriptionToFhir(two)
    expect(out.map((r) => r.id)).toEqual(['rx-1-0', 'rx-1-1'])
    expect(out.every((r) => r.resourceType === 'MedicationRequest')).toBe(true)
  })

  it('projects the entered content without loss (code, label, posology, route, duration, quantity)', () => {
    const [mr] = prescriptionToFhir(prescription())
    expect(mr.status).toBe('active')
    expect(mr.intent).toBe('order')
    expect(mr.subject).toEqual({ reference: 'Patient/pat-1' })
    expect(mr.encounter).toEqual({ reference: 'Encounter/enc-1' })
    expect(mr.requester).toEqual({ reference: 'Practitioner/user-1' })
    expect(mr.authoredOn).toBe('2026-07-13T10:00:00.000Z')

    const med = mr.medicationCodeableConcept as {
      text: string
      coding: { system: string; code: string; display: string }[]
    }
    expect(med.text).toBe('Amoxicilline 500 mg')
    expect(med.coding[0]).toEqual({
      system: CODE_SYSTEM.medication,
      code: 'AMOX-500',
      display: 'Amoxicilline',
    })

    const dosage = dosageOf(mr)
    expect(dosage.text).toBe('1 gélule x3/j')
    // Local route only — no SNOMED CT in the export.
    expect(dosage.route).toEqual({
      coding: [{ system: CODE_SYSTEM.route, code: 'oral' }],
    })
    expect(
      (dosage.timing as { repeat: { boundsDuration: { value: number } } }).repeat.boundsDuration.value,
    ).toBe(7)
    expect(mr.dispenseRequest).toEqual({ quantity: { value: 21 } })
  })

  it('emits only the local route code, never a SNOMED CT coding', () => {
    const cases: MedicationRoute[] = ['iv', 'im', 'inhaled', 'sublingual', 'oral']
    for (const route of cases) {
      const [mr] = prescriptionToFhir(prescription({ lines: [{ label: 'X', dosage: '1/j', route }] }))
      const coding = (dosageOf(mr).route as { coding: Coding[] }).coding
      expect(coding).toEqual([{ system: CODE_SYSTEM.route, code: route }])
      expect(
        coding.some((c) => c.system === EXTERNAL_SYSTEM.snomed),
        route,
      ).toBe(false)
    }
  })

  it('emits only the local coding for the `other` catch-all route (no faithful SNOMED equivalent)', () => {
    const [mr] = prescriptionToFhir(
      prescription({ lines: [{ label: 'X', dosage: '1/j', route: 'other' }] }),
    )
    expect(dosageOf(mr).route).toEqual({ coding: [{ system: CODE_SYSTEM.route, code: 'other' }] })
  })

  it('omits optional structures when the line has no route/duration/quantity', () => {
    const [mr] = prescriptionToFhir(prescription({ lines: [{ label: 'Sirop', dosage: '5 mL/j' }] }))
    const dosage = (mr.dosageInstruction as Record<string, unknown>[])[0]
    expect(dosage.route).toBeUndefined()
    expect(dosage.timing).toBeUndefined()
    expect(mr.dispenseRequest).toBeUndefined()
    const med = mr.medicationCodeableConcept as { text: string; coding?: unknown[] }
    expect(med.text).toBe('Sirop')
    expect(med.coding).toBeUndefined()
  })
})

describe('prescriptionToFhir — the structured dose', () => {
  it('carries the dose per take and the takes a day, in UCUM for milligrams', () => {
    const [mr] = prescriptionToFhir(
      prescription({
        lines: [
          {
            label: 'Paracétamol 500 mg',
            dosage: '1000 mg',
            durationDays: 3,
            dose: { amount: 1000, unit: 'mg', timesPerDay: 3 },
          },
        ],
      }),
    )
    const dosage = dosageOf(mr)
    expect(dosage.doseAndRate).toEqual([
      { doseQuantity: { value: 1000, unit: 'mg', system: EXTERNAL_SYSTEM.ucum, code: 'mg' } },
    ])
    expect((dosage.timing as { repeat: Record<string, unknown> }).repeat).toMatchObject({
      frequency: 3,
      period: 1,
      periodUnit: 'd',
      boundsDuration: { value: 3 },
    })
  })

  it('names a tablet by its form, without a code, and gives an as-needed reason as text', () => {
    const [mr] = prescriptionToFhir(
      prescription({
        lines: [
          {
            label: 'Paracétamol 500 mg',
            form: 'tablet',
            dosage: '1 comprimé',
            asNeeded: true,
            asNeededReason: 'si fièvre',
            dose: { amount: 1, unit: 'unit', timesPerDay: 4 },
          },
        ],
      }),
    )
    const dosage = dosageOf(mr)
    expect(dosage.doseAndRate).toEqual([{ doseQuantity: { value: 1, unit: 'tablet' } }])
    expect(dosage.asNeededCodeableConcept).toEqual({ text: 'si fièvre' })
    expect(dosage.asNeededBoolean).toBeUndefined()
  })
})

describe('prescriptionToFhir — revision chain (#279)', () => {
  it('a prescription a revision replaced is stopped, not active', () => {
    expect(prescriptionStatusToFhir('active', true)).toBe('stopped')
    // Later cancelled/completed status wins over superseded→stopped.
    expect(prescriptionStatusToFhir('cancelled', true)).toBe('cancelled')
    expect(prescriptionStatusToFhir('completed', true)).toBe('completed')
    const [mr] = prescriptionToFhir(prescription(), { superseded: true })
    expect(mr.status).toBe('stopped')
  })

  it('each line of the revision names the replaced prescription', () => {
    const [mr] = prescriptionToFhir(prescription({ id: 'rx-2', supersedes: 'rx-1' }))
    expect(mr.status).toBe('active')
    expect(mr.priorPrescription).toEqual({ reference: 'MedicationRequest/rx-1-0' })
    expect(prescriptionToFhir(prescription())[0].priorPrescription).toBeUndefined()
  })
})
