// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type {
  AcceptedBooking,
  AccountProfile,
  Availability,
  BookingRequest,
  PublicBookingCatalog,
} from '@kenelafia/api-contract'
import { addIsoDays } from '@kenelafia/api-contract'
import { patientFr as P } from '@kenelafia/i18n/patient/fr'
import { BookingApiError, type AvailabilityRequest, type BookingApi } from './api'
import { BookingPage } from './BookingPage'

const MOTIVE = '00000000-0000-4000-8000-0000000000a1'
const FOLLOW_UP = '00000000-0000-4000-8000-0000000000a2'
const DR_AWA = '00000000-0000-4000-8000-0000000000d1'
const DR_BAH = '00000000-0000-4000-8000-0000000000d2'

const catalog: PublicBookingCatalog = {
  siteId: 'demo-cdb',
  siteName: 'Cabinet Démo',
  phone: '+223 00 21 00 01',
  address: '1 avenue de la Paix',
  city: 'Bamako',
  bookingEnabled: true,
  accessInfo: 'Derrière le marché',
  paymentMethods: ['cash', 'mobile-money'],
  languages: ['fr', 'bm'],
  cancelCutoffHours: 2,
  motives: [
    {
      id: MOTIVE,
      label: 'Consultation',
      durationMinutes: 20,
      audience: 'public',
      clinicianIds: [DR_AWA, DR_BAH],
      instructions: 'Apportez votre carnet de santé.',
      priceXof: 5000,
    },
    {
      id: FOLLOW_UP,
      label: 'Suivi',
      durationMinutes: 15,
      audience: 'returning',
      clinicianIds: [DR_AWA],
    },
  ],
  clinicians: [
    {
      id: DR_AWA,
      name: 'Dr Awa',
      specialty: 'general-practice',
      languages: ['fr'],
      acceptsNewPatients: true,
    },
    { id: DR_BAH, name: 'Dr Bah', languages: [], acceptsNewPatients: true },
  ],
  openingHours: [{ weekday: 2, ranges: [{ start: '08:00', end: '12:00' }] }],
  firstOpening: '2026-10-13T09:00:00',
}

/** Pins 13 Oct 2026 slots; week of 19 Oct is empty until 28 Oct. */
function week(query: AvailabilityRequest): Availability {
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addIsoDays(query.from, i))
  if (query.from === '2026-10-19') {
    return {
      today: '2026-10-12',
      lastDate: '2026-11-10',
      days: days.map((date) => ({ date, slots: [] })),
      nextAvailable: '2026-10-28',
    }
  }
  return {
    today: '2026-10-12',
    lastDate: '2026-11-10',
    days: days.map((date) => ({
      date,
      slots:
        date === '2026-10-13'
          ? [
              { start: `${date}T09:00:00`, end: `${date}T09:20:00`, clinicianIds: [DR_AWA, DR_BAH] },
              { start: `${date}T14:40:00`, end: `${date}T15:00:00`, clinicianIds: [DR_BAH] },
            ]
          : [],
    })),
    nextAvailable: null,
  }
}

function fakeApi(overrides: Partial<BookingApi> = {}) {
  const booked: BookingRequest[] = []
  const api: BookingApi = {
    catalog: vi.fn(async () => catalog),
    availability: vi.fn(async (query: AvailabilityRequest) => week(query)),
    profiles: vi.fn(async (): Promise<AccountProfile[]> => []),
    book: vi.fn(async (request: BookingRequest): Promise<AcceptedBooking> => {
      booked.push(request)
      return {
        confirmationCode: 'ABCD2345',
        start: request.start,
        end: '2026-10-13T09:20:00',
        clinicianName: 'Dr Awa',
        motiveLabel: 'Consultation',
        instructions: 'Apportez votre carnet de santé.',
        manageToken: 'abcdefghijklmnopqrstuv',
      }
    }),
    ...overrides,
  }
  return { api, booked }
}

beforeEach(() => {
  window.history.replaceState(null, '', '/rdv/demo-cdb')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function bookUpToTheTime(api: BookingApi) {
  // Device clock on that Monday so the strip opens on the week with 13 Oct slots.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-12T08:00:00') })
  render(<BookingPage api={api} />)
  fireEvent.click(await screen.findByRole('button', { name: P.returningNo }))
  fireEvent.click(screen.getByRole('button', { name: /Consultation/ }))
  fireEvent.click(screen.getByRole('button', { name: new RegExp(P.firstAvailable) }))
  fireEvent.click(await screen.findByRole('button', { name: '09:00' }))
}

function fillIdentity() {
  fireEvent.change(screen.getByLabelText(new RegExp(`^${P.phone}`)), {
    target: { value: '+223 00 00 00 01' },
  })
  fireEvent.change(screen.getByLabelText(new RegExp(`^${P.family}`)), { target: { value: 'Traoré' } })
  fireEvent.change(screen.getByLabelText(new RegExp(`^${P.given}`)), { target: { value: 'Awa' } })
}

describe('the patient booking page', () => {
  it('books a motive with the first clinician free, from a phone number and two names', async () => {
    const { api, booked } = fakeApi()
    await bookUpToTheTime(api)

    expect(screen.getByRole('heading', { name: P.identityQuestion })).toBeInTheDocument()
    fillIdentity()
    fireEvent.click(screen.getByRole('button', { name: P.continue }))

    expect(screen.getByRole('heading', { name: P.recapTitle })).toBeInTheDocument()
    expect(screen.getByText('Apportez votre carnet de santé.')).toBeInTheDocument()
    expect(screen.getByText(/mardi 13 octobre à 09:00/)).toBeInTheDocument()
    expect(screen.getByText(P.recapPrice).nextElementSibling).toHaveTextContent(/^5\s000 FCFA$/)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))

    const done = await screen.findByRole('heading', { name: P.doneTitle })
    expect(document.activeElement).toBe(done)
    expect(screen.getByText('ABCD2345')).toBeInTheDocument()
    expect(screen.getAllByText('Derrière le marché')).toHaveLength(1)
    expect(booked).toEqual([
      {
        motiveId: MOTIVE,
        start: '2026-10-13T09:00:00',
        returning: false,
        smsReminders: true,
        identity: { family: 'Traoré', given: 'Awa', phone: '+223 00 00 00 01' },
      },
    ])
  })

  it('names every field left empty, in screen order, and puts the cursor on the first', async () => {
    const { api } = fakeApi()
    await bookUpToTheTime(api)
    fireEvent.click(screen.getByRole('button', { name: P.continue }))

    const phone = screen.getByLabelText(new RegExp(`^${P.phone}`))
    expect(phone).toHaveAccessibleDescription(new RegExp(P.invalid.phoneMissing))
    expect(screen.getByLabelText(new RegExp(`^${P.family}`))).toHaveAccessibleDescription(
      P.invalid.familyMissing,
    )
    expect(screen.getByLabelText(new RegExp(`^${P.given}`))).toHaveAccessibleDescription(
      P.invalid.givenMissing,
    )
    expect(document.activeElement).toBe(phone)
    expect(api.book).not.toHaveBeenCalled()

    fireEvent.change(phone, { target: { value: '+223 00 00 00 01' } })
    // Said of an empty field, the message goes once the field is filled; the others stay.
    expect(phone).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByText(P.invalid.phoneMissing)).toBeNull()
    expect(screen.getByText(P.invalid.familyMissing)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(new RegExp(`^${P.family}`)), { target: { value: 'T4' } })
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    const family = screen.getByLabelText(new RegExp(`^${P.family}`))
    expect(family).toHaveAccessibleDescription(P.invalid.family)
    expect(document.activeElement).toBe(family)
  })

  it('books for a relative: the patient’s names and birth date, the booker’s names and number', async () => {
    const { api, booked } = fakeApi()
    await bookUpToTheTime(api)
    fireEvent.click(screen.getByRole('radio', { name: P.forRelative }))
    const patient = screen.getByRole('group', { name: P.patientTitle })
    const booker = screen.getByRole('group', { name: P.bookerTitle })
    const field = (group: HTMLElement, label: string, value: string) =>
      fireEvent.change(within(group).getByLabelText(new RegExp(`^${label}`)), { target: { value } })
    field(patient, P.family, 'Traoré')
    field(patient, P.given, 'Fanta')
    field(booker, P.family, 'Traoré')
    field(booker, P.given, 'Awa')
    field(booker, P.bookerPhone, '+223 00 00 00 01')
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    expect(await screen.findByText(P.invalid.birthDateMissing)).toBeInTheDocument()
    field(patient, P.birthDate, '2021-03-02')
    fireEvent.click(screen.getByRole('button', { name: P.continue }))

    expect(screen.getByText(P.recapBookedBy)).toBeInTheDocument()
    expect(screen.getByText('Awa Traoré · +223 00 00 00 01')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))
    expect(await screen.findByRole('heading', { name: P.doneTitle })).toBeInTheDocument()
    expect(booked[0]?.identity).toEqual({
      family: 'Traoré',
      given: 'Fanta',
      phone: '+223 00 00 00 01',
      birthDate: '2021-03-02',
      bookedBy: { family: 'Traoré', given: 'Awa' },
    })
  })

  it('asks once who the visit is for, and shows a relative of the account as it will be sent', async () => {
    const holder: AccountProfile = {
      id: '00000000-0000-4000-8000-0000000000b1',
      relationship: 'self',
      family: 'Traoré',
      given: 'Awa',
      phone: '+223 00 00 00 01',
    }
    const child: AccountProfile = {
      id: '00000000-0000-4000-8000-0000000000b2',
      relationship: 'child',
      family: 'Traoré',
      given: 'Fanta',
      birthDate: '2021-03-02',
      gender: 'female',
    }
    const { api, booked } = fakeApi({ profiles: vi.fn(async () => [holder, child]) })
    await bookUpToTheTime(api)

    expect(screen.getAllByRole('group', { name: P.forWhom })).toHaveLength(1)
    expect(screen.getByRole('radio', { name: /^Awa Traoré/ })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: /^Fanta Traoré/ }))
    // Known profile: summary only, not a form to refill.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByText('Né ou née le 2 mars 2021')).toBeInTheDocument()
    expect(screen.getByText(P.personTexts.replace('{phone}', '+223 00 00 00 01'))).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    expect(screen.getByText('Awa Traoré · +223 00 00 00 01')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))

    expect(await screen.findByRole('heading', { name: P.doneTitle })).toBeInTheDocument()
    expect(booked[0]).toMatchObject({
      profileId: child.id,
      identity: {
        family: 'Traoré',
        given: 'Fanta',
        phone: '+223 00 00 00 01',
        birthDate: '2021-03-02',
        gender: 'female',
        bookedBy: { family: 'Traoré', given: 'Awa' },
      },
    })
  })

  it('books for someone else than the account’s people without naming any of them', async () => {
    const holder: AccountProfile = {
      id: '00000000-0000-4000-8000-0000000000b1',
      relationship: 'self',
      family: 'Traoré',
      given: 'Awa',
      phone: '+223 00 00 00 01',
    }
    const { api, booked } = fakeApi({ profiles: vi.fn(async () => [holder]) })
    await bookUpToTheTime(api)

    fireEvent.click(screen.getByRole('radio', { name: P.someoneElse }))
    expect(screen.getAllByRole('group', { name: P.forWhom })).toHaveLength(1)
    const patient = screen.getByRole('group', { name: P.patientTitle })
    const booker = screen.getByRole('group', { name: P.bookerTitle })
    expect(within(patient).getByLabelText(new RegExp(`^${P.family}`))).toHaveValue('')
    expect(within(booker).getByLabelText(new RegExp(`^${P.bookerPhone}`))).toHaveValue(
      '+223 00 00 00 01',
    )
    const field = (label: string, value: string) =>
      fireEvent.change(within(patient).getByLabelText(new RegExp(`^${label}`)), { target: { value } })
    field(P.family, 'Keita')
    field(P.given, 'Moussa')
    field(P.birthDate, '1950-01-01')
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))

    expect(await screen.findByRole('heading', { name: P.doneTitle })).toBeInTheDocument()
    expect(booked[0]).not.toHaveProperty('profileId')
    expect(booked[0]?.identity).toEqual({
      family: 'Keita',
      given: 'Moussa',
      birthDate: '1950-01-01',
      phone: '+223 00 00 00 01',
      bookedBy: { family: 'Traoré', given: 'Awa' },
    })
  })

  it('lets the patient change a known person’s details before booking', async () => {
    const holder: AccountProfile = {
      id: '00000000-0000-4000-8000-0000000000b1',
      relationship: 'self',
      family: 'Traoré',
      given: 'Awa',
      phone: '+223 00 00 00 01',
    }
    const { api, booked } = fakeApi({ profiles: vi.fn(async () => [holder]) })
    await bookUpToTheTime(api)
    fireEvent.click(screen.getByRole('button', { name: P.personEdit }))
    const phone = screen.getByLabelText(new RegExp(`^${P.phone}`))
    expect(phone).toHaveValue('+223 00 00 00 01')
    fireEvent.change(phone, { target: { value: '+223 00 00 00 09' } })
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))
    expect(await screen.findByRole('heading', { name: P.doneTitle })).toBeInTheDocument()
    expect(booked[0]).toMatchObject({
      profileId: holder.id,
      identity: { family: 'Traoré', given: 'Awa', phone: '+223 00 00 00 09' },
    })
  })

  it('offers a follow-up only to a patient the facility knows, and shows its price and length', async () => {
    const { api } = fakeApi()
    render(<BookingPage api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: P.returningNo }))
    expect(screen.queryByRole('button', { name: /Suivi/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Consultation/ })).toHaveTextContent(
      /20 min · 5\s000 FCFA/,
    )
    fireEvent.click(screen.getByRole('button', { name: new RegExp(P.back) }))
    fireEvent.popState(window, { state: { step: 'returning' } })
    fireEvent.click(await screen.findByRole('button', { name: P.returningYes }))
    expect(screen.getByRole('button', { name: /Suivi/ })).toBeInTheDocument()
  })

  it('goes back to the times of the day being chosen when that time was taken meanwhile', async () => {
    // Fixture: one free slot on Tuesday of each week.
    const tuesdays = (query: AvailabilityRequest): Availability => {
      const shown = week({ ...query, from: '2026-10-12' })
      const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addIsoDays(query.from, i))
      return {
        ...shown,
        days: days.map((date) => ({
          date,
          slots: ['2026-10-13', '2026-10-20'].includes(date)
            ? [{ start: `${date}T09:00:00`, end: `${date}T09:20:00`, clinicianIds: [DR_AWA] }]
            : [],
        })),
      }
    }
    const { api } = fakeApi({
      availability: vi.fn(async (query: AvailabilityRequest) => tuesdays(query)),
      book: vi.fn(async () => Promise.reject(new BookingApiError('booking.slot_taken'))),
    })
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-12T08:00:00') })
    render(<BookingPage api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: P.returningNo }))
    fireEvent.click(screen.getByRole('button', { name: /Consultation/ }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(P.firstAvailable) }))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(P.nextWeek) }))
    fireEvent.click(await screen.findByRole('button', { name: /mardi 20 octobre/ }))
    fireEvent.click(await screen.findByRole('button', { name: '09:00' }))
    fillIdentity()
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))
    expect(await screen.findByText(P.errors.slotTaken)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: P.slotQuestion })).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: /mardi 20 octobre/ })).toBeInTheDocument()
    expect(api.availability).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-19' }))
  })

  it('keeps the confirmation when the number already has too many pending bookings', async () => {
    const { api } = fakeApi({
      book: vi.fn(async () => Promise.reject(new BookingApiError('booking.too_many_pending'))),
    })
    await bookUpToTheTime(api)
    fillIdentity()
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))
    expect(await screen.findByText(P.errors.tooManyPending)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: P.recapTitle })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: P.confirm })).toBeInTheDocument()
  })

  it('asks again who the visit is for when the chosen profile has disappeared', async () => {
    const holder: AccountProfile = {
      id: '00000000-0000-4000-8000-0000000000b1',
      relationship: 'self',
      family: 'Traoré',
      given: 'Awa',
      phone: '+223 00 00 00 01',
    }
    const child: AccountProfile = {
      id: '00000000-0000-4000-8000-0000000000b2',
      relationship: 'child',
      family: 'Traoré',
      given: 'Fanta',
      birthDate: '2021-03-02',
    }
    const { api } = fakeApi({
      profiles: vi.fn(async () => [holder, child]),
      book: vi.fn(async () => Promise.reject(new BookingApiError('ecosystem.profile_not_found'))),
    })
    await bookUpToTheTime(api)
    fireEvent.click(screen.getByRole('radio', { name: /^Fanta Traoré/ }))
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))
    expect(await screen.findByText(P.errors.profileGone)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: P.identityQuestion })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /^Fanta Traoré/ })).not.toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Awa Traoré/ })).toBeInTheDocument()
  })

  it('jumps from an empty week to the next day with a free time', async () => {
    const { api } = fakeApi()
    await bookUpToTheTime(api)
    fireEvent.popState(window, { state: { step: 'slot' } })
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(P.nextWeek) }))
    const jump = await screen.findByRole('button', { name: /mercredi 28 octobre/ })
    fireEvent.click(jump)
    expect(api.availability).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-26' }))
  })

  it('hands the patient the link that moves or cancels the appointment', async () => {
    const { api } = fakeApi()
    await bookUpToTheTime(api)
    fillIdentity()
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))
    const link = await screen.findByRole('link', { name: P.manage.open })
    expect(link).toHaveAttribute('href', '/r/abcdefghijklmnopqrstuv')
  })

  it('leaves the confirmation at the appointment’s own address, so a reload shows it again', async () => {
    const { api } = fakeApi()
    await bookUpToTheTime(api)
    expect(window.location.pathname).toBe('/rdv/demo-cdb')
    fillIdentity()
    fireEvent.click(screen.getByRole('button', { name: P.continue }))
    fireEvent.click(screen.getByRole('button', { name: P.confirm }))
    await screen.findByRole('heading', { name: P.doneTitle })
    // Confirmation lives at `/r/<token>` so reload opens manage, not the funnel.
    expect(window.location.pathname).toBe('/r/abcdefghijklmnopqrstuv')
  })

  it('shows one way back on each step: the facility page first, then the previous question', async () => {
    const { api } = fakeApi()
    render(<BookingPage api={api} />)
    await screen.findByRole('button', { name: P.returningNo })
    const ways = () =>
      screen
        .queryAllByRole('link')
        .concat(screen.queryAllByRole('button'))
        .filter((el) => /Retour|Voir la fiche|annuaire/.test(el.textContent ?? ''))
    expect(ways().map((el) => el.textContent)).toEqual([`‹ ${P.backToFacility}`])
    expect(ways()[0]).toHaveAttribute('href', '/cabinet/demo-cdb')
    fireEvent.click(screen.getByRole('button', { name: P.returningNo }))
    expect(ways().map((el) => el.textContent)).toEqual([`‹ ${P.back}`])
  })

  it('shows a facility that does not book online, and how to call it', async () => {
    const { api } = fakeApi({ catalog: vi.fn(async () => ({ ...catalog, bookingEnabled: false })) })
    render(<BookingPage api={api} />)
    expect(await screen.findByRole('heading', { name: P.closedTitle })).toBeInTheDocument()
    expect(screen.getByText(P.callUs.replace('{phone}', '+223 00 21 00 01'))).toBeInTheDocument()
    const facts = screen.getByText(P.paymentTitle).closest('dl') as HTMLElement
    expect(within(facts).getByText('Espèces, Mobile money')).toBeInTheDocument()
  })

  it('says plainly when the link names no facility, or the facility cannot be reached', async () => {
    render(<BookingPage api={null} />)
    expect(screen.getByText(P.errors.missingLink)).toBeInTheDocument()
    cleanup()
    // Unknown site is final: directory link, no retry.
    const unknown = fakeApi({
      catalog: vi.fn(async () => Promise.reject(new BookingApiError('site.not_found'))),
    })
    render(<BookingPage api={unknown.api} />)
    expect(await screen.findByText(P.errors.siteUnknown)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: P.retry })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: P.backToDirectory })).toBeInTheDocument()
    cleanup()
    const { api } = fakeApi({
      catalog: vi.fn(async () => Promise.reject(new BookingApiError('offline'))),
    })
    render(<BookingPage api={api} />)
    expect(await screen.findByText(P.errors.offline)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: P.retry })).toBeInTheDocument()
  })
})
