// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { PrintConsultationReport } from './PrintConsultationReport'
import { S, fmt } from '@/i18n'
import { buildConsultationReport } from './consultationReport'
import type { Encounter, Observation, Patient } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'

/** Pins letterhead (graceful empty fields), measurements, and practitioner signature block. */

const site = {
  name: 'CSCOM Test',
  address: 'Route de Ségou',
  city: 'Kati',
  phone: '00 20 20 20',
} as unknown as SiteSingleton

const data = buildConsultationReport({
  patient: {
    readableId: 'CSK-1A2B3C',
    family: 'Traoré',
    given: ['Awa'],
    birthDate: '1998-05-10',
    birthDateEstimated: false,
    phone: '00700000',
  } as unknown as Patient,
  encounter: {
    id: 'enc-1',
    type: { text: 'CPN 1' },
    periodStart: '2026-07-01T09:00:00.000Z',
  } as unknown as Encounter,
  observations: [
    { encounterId: 'enc-1', conceptCode: 'poids', value: 62, derived: false },
  ] as unknown as Observation[],
  practitionerName: 'Dr Test',
  at: '2026-07-12T10:00:00.000Z',
})

describe('PrintConsultationReport (rendering)', () => {
  afterEach(cleanup)

  it('shows the centre letterhead, the title, the measurement and the practitioner', () => {
    render(<PrintConsultationReport data={data} site={site} onClose={() => {}} />)
    expect(screen.getByText('CSCOM Test')).toBeInTheDocument()
    expect(screen.getByText(/Route de Ségou/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Compte-rendu de consultation/ })).toBeInTheDocument()
    expect(screen.getByText('Poids')).toBeInTheDocument()
    expect(screen.getByText('Dr Test')).toBeInTheDocument()
  })

  it('prints a letter’s recipient and what it froze, and says when a list was empty', () => {
    const L = S.reports.letters
    const letter = {
      purpose: 'referral' as const,
      recipient: 'Hôpital de district A',
      allergies: ['Pénicillines — Urticaire'],
      treatments: [],
      problems: ['Diabète de type 2 (U99.1)'],
    }
    render(
      <PrintConsultationReport
        data={{ ...data, narrative: 'Avis demandé.', letter }}
        site={site}
        onClose={() => {}}
      />,
    )
    expect(
      screen.getByText(fmt(L.recipientLine, { recipient: 'Hôpital de district A' })),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: L.allergies })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: L.narrativeLabelReferral })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: S.documents.sectionNarrative })).not.toBeInTheDocument()
    expect(screen.getByText('Pénicillines — Urticaire')).toBeInTheDocument()
    expect(screen.getByText('Diabète de type 2 (U99.1)')).toBeInTheDocument()
    // No current treatment at signature: the letter says so, it does not leave the reader guessing.
    expect(screen.getByText(L.noneRecorded)).toBeInTheDocument()
  })

  it('prints no letter block on a consultation report', () => {
    render(<PrintConsultationReport data={data} site={site} onClose={() => {}} />)
    expect(screen.queryByRole('heading', { name: S.reports.letters.allergies })).not.toBeInTheDocument()
  })

  it('does not print a clinical-content disclaimer in the footer', () => {
    render(<PrintConsultationReport data={data} site={site} onClose={() => {}} />)
    expect(screen.queryByText(/protocole certifié/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/avis médical/i)).not.toBeInTheDocument()
  })

  it('heads the identity block with the patient’s own grammatical gender', () => {
    render(
      <PrintConsultationReport
        data={{ ...data, patientHeading: 'Patient' }}
        site={site}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Patient' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Patiente' })).toBeNull()
  })
})
