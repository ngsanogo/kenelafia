import { describe, expect, it } from 'vitest'
import type { Appointment, Invoice, Patient } from '@kenelafia/domain/entities'
import {
  appointmentToFhir,
  appointmentStatusToFhir,
  coverageToFhir,
  invoiceToFhir,
  buildPatientBundle,
  type FhirResource,
} from './resources'
import { CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'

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

const appointment: Appointment = {
  ...meta,
  id: 'ap1',
  kind: 'Appointment',
  patientId: 'p1',
  practitionerId: 'dr1',
  programId: 'cpn',
  scheduledStart: '2026-06-01T09:00:00Z',
  scheduledEnd: '2026-06-01T09:30:00Z',
  status: 'booked',
  reason: 'CPN 2',
}

const invoice: Invoice = {
  ...meta,
  id: 'inv1',
  kind: 'Invoice',
  patientId: 'p1',
  readableId: 'INV-26-0001',
  currency: 'XOF',
  status: 'issued',
  issuedAt: '2026-06-01T10:00:00Z',
  lines: [
    {
      tariffCode: 'CONSULT-GEN',
      label: 'Consultation',
      category: 'consultation',
      unitPriceXof: 2000,
      quantity: 1,
    },
    { label: 'Pansement', category: 'procedure', unitPriceXof: 500, quantity: 3 },
  ],
}

describe('appointmentToFhir', () => {
  it('maps internal status to the FHIR Appointment status vocabulary', () => {
    expect(appointmentStatusToFhir('completed')).toBe('fulfilled')
    expect(appointmentStatusToFhir('no-show')).toBe('noshow')
    expect(appointmentStatusToFhir('checked-in')).toBe('checked-in')
  })

  it('projects programme, start/end, participants and reason', () => {
    const r = appointmentToFhir(appointment)
    expect(r.resourceType).toBe('Appointment')
    expect(r.status).toBe('booked')
    expect(r.start).toBe('2026-06-01T09:00:00Z')
    expect(r.end).toBe('2026-06-01T09:30:00Z')
    expect((r.serviceType as { coding: { system: string; code: string }[] }[])[0].coding[0]).toEqual({
      system: CODE_SYSTEM.program,
      code: 'cpn',
    })
    const participants = r.participant as { actor: { reference: string } }[]
    expect(participants.map((p) => p.actor.reference)).toEqual(['Patient/p1', 'Practitioner/dr1'])
    expect((r.reasonCode as { text: string }[])[0].text).toBe('CPN 2')
  })

  it('omits the practitioner participant when there is none', () => {
    const r = appointmentToFhir({ ...appointment, practitionerId: undefined })
    expect((r.participant as unknown[]).length).toBe(1)
  })
})

describe('coverageToFhir', () => {
  it('is null when the patient has no coverage (nothing to project)', () => {
    expect(coverageToFhir(patient)).toBeNull()
  })

  it('projects type, payer, member id and validity period', () => {
    const covered: Patient = {
      ...patient,
      coverage: {
        type: 'amo',
        payer: 'CANAM',
        memberId: 'AMO-42',
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
      },
    }
    const r = coverageToFhir(covered)!
    expect(r.resourceType).toBe('Coverage')
    expect((r.type as { coding: { code: string }[] }).coding[0].code).toBe('amo')
    expect((r.payor as { display: string }[])[0].display).toBe('CANAM')
    expect(r.subscriberId).toBe('AMO-42')
    expect(r.period).toEqual({ start: '2026-01-01', end: '2026-12-31' })
    expect((r.beneficiary as { reference: string }).reference).toBe('Patient/p1')
  })
})

describe('invoiceToFhir', () => {
  it('projects line items and a computed gross total in XOF', () => {
    const r = invoiceToFhir(invoice)
    expect(r.resourceType).toBe('Invoice')
    expect(r.status).toBe('issued')
    expect((r.identifier as { value: string }[])[0].value).toBe('INV-26-0001')
    expect(r.totalGross).toEqual({ value: 2000 + 500 * 3, currency: 'XOF' })
    expect((r.lineItem as unknown[]).length).toBe(2)
  })

  it('says an amount in the main unit of its currency', () => {
    const r = invoiceToFhir({
      ...invoice,
      currency: 'EUR',
      lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2_650, quantity: 2 }],
    })
    expect(r.totalGross).toEqual({ value: 53, currency: 'EUR' })
    expect(JSON.stringify(r.lineItem)).toContain('"amount":{"value":26.5,"currency":"EUR"}')
  })

  it('maps a voided invoice to cancelled and carries the reason', () => {
    const r = invoiceToFhir({ ...invoice, status: 'void', voidReason: 'Erreur de saisie' })
    expect(r.status).toBe('cancelled')
    expect(r.cancelledReason).toBe('Erreur de saisie')
  })
})

describe('buildPatientBundle — additive resources (#49)', () => {
  it('includes Coverage, Appointment and Invoice entries alongside the record', () => {
    const covered: Patient = { ...patient, coverage: { type: 'self-pay' } }
    const bundle = buildPatientBundle(covered, [], [], [], {
      appointments: [appointment],
      invoices: [invoice],
    })
    const types = bundle.entry.map((e) => e.resource.resourceType)
    expect(types).toContain('Coverage')
    expect(types).toContain('Appointment')
    expect(types).toContain('Invoice')
  })

  it('refuses an appointment belonging to another patient (referential guard)', () => {
    expect(() =>
      buildPatientBundle(patient, [], [], [], {
        appointments: [{ ...appointment, patientId: 'other' }],
      }),
    ).toThrow(/different patient/)
  })

  it('adds no Coverage entry when the patient has none', () => {
    const bundle = buildPatientBundle(patient, [], [], [])
    const coverage = bundle.entry.find(
      (e: { resource: FhirResource }) => e.resource.resourceType === 'Coverage',
    )
    expect(coverage).toBeUndefined()
  })
})
