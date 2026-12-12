// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PrintPrescription } from './PrintPrescription'
import { S, fmt } from '@/i18n'
import type { Patient, Prescription } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'

/** Pins letterhead, patient, entered posology blocks, and prescriber signature footer. */

const site = {
  name: 'CSCOM Test',
  address: 'Route de Ségou',
  city: 'Kati',
  phone: '00 20 20 20',
} as unknown as SiteSingleton

const patient = {
  readableId: 'CSK-1A2B3C',
  family: 'Traoré',
  given: ['Awa'],
  gender: 'female',
  birthDate: '2025-05-13',
  birthDatePrecision: 'day',
  birthDateEstimated: false,
} as unknown as Patient

const prescription = {
  id: 'rx-1',
  patientId: 'pat-1',
  prescriberId: 'user-1',
  prescribedAt: '2026-07-13T10:00:00.000Z',
  status: 'active',
  lines: [
    {
      label: 'Amoxicilline 500 mg',
      dosage: '1 gélule matin et soir',
      route: 'oral',
      frequency: '2×/jour',
      durationDays: 7,
      quantity: 14,
      instructions: 'après les repas',
    },
  ],
} as unknown as Prescription

describe('PrintPrescription (render)', () => {
  afterEach(cleanup)

  it('shows the center header, the patient, the medication and the prescriber', () => {
    render(
      <PrintPrescription
        prescription={prescription}
        patient={patient}
        prescriberName="Dr Test"
        prescriberNumber="M-1234"
        integrityVerified
        site={site}
        onClose={() => {}}
      />,
    )
    expect(screen.getByText('CSCOM Test')).toBeInTheDocument()
    expect(
      screen.getByText(fmt(S.documents.professionalNumber, { number: 'M-1234' })),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Ordonnance/ })).toBeInTheDocument()
    expect(screen.getByText(/Amoxicilline 500 mg/)).toBeInTheDocument()
    expect(screen.getByText('1 gélule matin et soir')).toBeInTheDocument()
    expect(screen.getByText(/Voie orale/)).toBeInTheDocument()
    expect(screen.getByText(/7 j/)).toBeInTheDocument()
    expect(screen.getByText('après les repas')).toBeInTheDocument()
    expect(screen.getByText('Dr Test')).toBeInTheDocument()
    expect(screen.getByText('CSK-1A2B3C')).toBeInTheDocument()
    expect(screen.getByText(S.patient.genderFemale)).toBeInTheDocument()
    // Her age on the day of the prescription, whenever it is printed again.
    expect(screen.getByText('13 mai 2025 (14 mois)')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('prints why an as-needed line is taken', () => {
    const prn = {
      ...prescription,
      lines: [
        {
          label: 'Paracétamol 500 mg',
          dosage: '1 comprimé',
          asNeeded: true,
          asNeededReason: 'si fièvre',
          dose: { amount: 1, unit: 'unit', timesPerDay: 4 },
        },
      ],
    } as unknown as Prescription
    render(
      <PrintPrescription
        prescription={prn}
        patient={patient}
        prescriberName="Dr Test"
        integrityVerified
        site={site}
        onClose={() => {}}
      />,
    )
    expect(screen.getByText(/si besoin : si fièvre/)).toBeInTheDocument()
  })

  it('prints a red integrity alert when the seal no longer matches the lines', () => {
    render(
      <PrintPrescription
        prescription={prescription}
        patient={patient}
        prescriberName="Dr Test"
        integrityVerified={false}
        site={site}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent(S.documents.integrityFailed)
  })
})
