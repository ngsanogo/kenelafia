// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { PublicBookingCatalog } from '@kenelafia/api-contract'
import { patientFr as P } from '@kenelafia/i18n/patient/fr'
import { BookingApiError, type BookingApi } from './api'
import { rememberDirectorySearch } from './navMemory'
import { ProfilePage } from './ProfilePage'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

const DR_AWA = '00000000-0000-4000-8000-0000000000d1'

const catalog: PublicBookingCatalog = {
  siteId: 'demo-cdb',
  siteName: 'Cabinet Démo',
  phone: '+223 00 21 00 01',
  address: '1 avenue de la Paix',
  city: 'Bamako',
  bookingEnabled: true,
  presentation: 'Un cabinet de quartier.',
  paymentMethods: ['cash'],
  languages: ['fr'],
  cancelCutoffHours: 2,
  motives: [
    {
      id: '00000000-0000-4000-8000-0000000000a1',
      label: 'Consultation',
      durationMinutes: 20,
      audience: 'public',
      clinicianIds: [DR_AWA],
      priceXof: 5000,
    },
  ],
  clinicians: [
    {
      id: DR_AWA,
      name: 'Dr Awa',
      specialty: 'pediatrics',
      languages: ['fr'],
      acceptsNewPatients: false,
    },
  ],
  openingHours: [
    {
      weekday: 1,
      ranges: [
        { start: '08:00', end: '12:00' },
        { start: '14:00', end: '18:00' },
      ],
    },
  ],
  firstOpening: '2026-10-13T09:00:00',
}

function apiAnswering(answer: PublicBookingCatalog | BookingApiError): BookingApi {
  return {
    profiles: async () => [],
    catalog: async () => {
      if (answer instanceof BookingApiError) throw answer
      return answer
    },
    availability: async () => {
      throw new Error('not on this page')
    },
    book: async () => {
      throw new Error('not on this page')
    },
  }
}

describe('a facility’s public page', () => {
  it('shows who the facility is, its first free time and the way to book', async () => {
    render(<ProfilePage api={apiAnswering(catalog)} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Cabinet Démo' })).toBeInTheDocument()
    expect(screen.getByText('Pédiatrie')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: P.profile.book })).toHaveAttribute('href', '/rdv/demo-cdb')
    expect(screen.getByText('Prochaine disponibilité : mardi 13 octobre à 09:00')).toBeInTheDocument()
    expect(screen.getByText('Un cabinet de quartier.')).toBeInTheDocument()
    expect(screen.getByText('Consultation')).toBeInTheDocument()
    // Locale thousands separator (narrow space), not a plain ASCII space.
    expect(screen.getByText(/^20 min · 5\s000 FCFA$/)).toBeInTheDocument()
    expect(screen.getByText(/Patients déjà suivis uniquement/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Appeler le +223 00 21 00 01' })).toHaveAttribute(
      'href',
      'tel:+22300210001',
    )
  })

  it('lists every day of the week, a day nobody receives as closed', async () => {
    render(<ProfilePage api={apiAnswering(catalog)} />)
    const hours = (await screen.findByRole('heading', { name: P.profile.hoursTitle })).closest(
      'section',
    )!
    expect(within(hours).getByText('08:00–12:00, 14:00–18:00')).toBeInTheDocument()
    expect(within(hours).getAllByText(P.profile.closedDay)).toHaveLength(6)
  })

  it('says to call when the facility does not book online', async () => {
    render(<ProfilePage api={apiAnswering({ ...catalog, bookingEnabled: false, firstOpening: null })} />)
    expect(await screen.findByText(P.closedBody)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: P.profile.book })).not.toBeInTheDocument()
  })

  it('says when the link names no facility the server knows', async () => {
    render(<ProfilePage api={apiAnswering(new BookingApiError('site.not_found'))} />)
    expect(await screen.findByText(P.errors.siteUnknown)).toBeInTheDocument()
  })

  it('returns to the directory search the visitor left', async () => {
    rememberDirectorySearch({ city: 'Bamako', specialty: 'pediatrics' })
    render(<ProfilePage api={apiAnswering(catalog)} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Cabinet Démo' })).toBeInTheDocument()
    const back = screen.getAllByRole('link', { name: new RegExp(P.backToDirectory) })
    expect(back).toHaveLength(1)
    expect(back[0]).toHaveAttribute('href', '/annuaire?ville=Bamako&specialite=pediatrics')
  })

  it('gives the number to call and directions, beside the address', async () => {
    render(<ProfilePage api={apiAnswering({ ...catalog, latitude: 12.6392, longitude: -8.0029 })} />)
    await screen.findByRole('heading', { level: 1, name: 'Cabinet Démo' })
    expect(screen.getByRole('link', { name: P.directions })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/directions?route=%3B12.6392%2C-8.0029',
    )
    expect(screen.getByRole('link', { name: /^Appeler le / })).toHaveAttribute(
      'href',
      expect.stringMatching(/^tel:\+?\d+$/),
    )
  })
})
