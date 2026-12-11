// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { addIsoDays, type Availability, type ManagedAppointment } from '@kenelafia/api-contract'
import { patientFr as P } from '@kenelafia/i18n/patient/fr'
import { BookingApiError, type ManageApi } from './api'
import { ManagePage } from './ManagePage'
import { manageTokenFromPath, patientPageOf } from './route'

const booked: ManagedAppointment = {
  siteId: 'demo-cdb',
  siteName: 'Cabinet Démo',
  phone: '+223 00 21 00 01',
  address: '1 avenue de la Paix',
  start: '2026-10-13T09:00:00',
  end: '2026-10-13T09:20:00',
  clinicianId: 'dr',
  clinicianName: 'Dr Awa',
  motiveLabel: 'Consultation',
  confirmationCode: 'ABCD2345',
  status: 'booked',
  changeUntil: '2026-10-13T07:00:00',
}

function week(from: string): Availability {
  return {
    today: '2026-10-12',
    lastDate: '2026-11-10',
    days: [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const date = addIsoDays(from, i)
      return {
        date,
        slots:
          date === '2026-10-14'
            ? [{ start: `${date}T10:00:00`, end: `${date}T10:20:00`, clinicianIds: ['dr'] }]
            : [],
      }
    }),
    nextAvailable: null,
  }
}

function fakeApi(view: ManagedAppointment, overrides: Partial<ManageApi> = {}): ManageApi {
  return {
    token: 'abcdefghijklmnopqrstuv',
    view: vi.fn(async () => view),
    availability: vi.fn(async (from: string) => week(from)),
    cancel: vi.fn(async () => ({ ...view, status: 'cancelled' as const, changeUntil: null })),
    move: vi.fn(async (start: string) => ({
      ...view,
      pending: { kind: 'move' as const, start, end: start.replace('10:00', '10:20') },
      changeUntil: null,
    })),
    stopMessages: vi.fn(async () => undefined),
    earlier: vi.fn(async (wanted: boolean) => ({ ...view, earlier: { wanted } })),
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the manage link page', () => {
  it('shares the public chrome so the person can leave for home or the doors', async () => {
    render(<ManagePage api={fakeApi(booked)} />)
    await screen.findByRole('heading', { name: P.manage.status.booked })
    expect(screen.getByRole('link', { name: P.home.brandAria })).toHaveAttribute('href', '/')
    expect(screen.getByRole('link', { name: P.home.professional })).toHaveAttribute(
      'href',
      '/professionnels',
    )
    expect(screen.getByRole('link', { name: P.home.patient })).toHaveAttribute('href', '/pro/compte')
  })

  it('lets the patient ask to hear of an earlier time, where the facility texts them', async () => {
    const api = fakeApi({ ...booked, earlier: { wanted: false } })
    render(<ManagePage api={api} />)
    const ask = await screen.findByRole('checkbox', { name: new RegExp(P.manage.earlier) })
    expect(ask).not.toBeChecked()
    fireEvent.click(ask)
    expect(await screen.findByRole('checkbox', { name: new RegExp(P.manage.earlier) })).toBeChecked()
    expect(api.earlier).toHaveBeenCalledWith(true)
  })

  it('offers no such request where the facility does not text earlier times', async () => {
    render(<ManagePage api={fakeApi(booked)} />)
    await screen.findByRole('heading', { name: P.manage.status.booked })
    expect(
      screen.queryByRole('checkbox', { name: new RegExp(P.manage.earlier) }),
    ).not.toBeInTheDocument()
  })

  it('shows the appointment and until when it can change online', async () => {
    render(<ManagePage api={fakeApi(booked)} />)
    expect(await screen.findByRole('heading', { name: P.manage.status.booked })).toBeInTheDocument()
    expect(screen.getByText(/mardi 13 octobre à 09:00/)).toBeInTheDocument()
    expect(screen.getByText(/mardi 13 octobre à 07:00/)).toBeInTheDocument()
    expect(screen.getByText('ABCD2345')).toBeInTheDocument()
  })

  it('cancels after a second press, shows it cancelled, and offers to book again', async () => {
    const api = fakeApi(booked)
    render(<ManagePage api={api} />)
    expect(screen.queryByRole('link', { name: P.manage.rebook })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: P.manage.cancel }))
    expect(api.cancel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: P.cancelYes }))
    expect(await screen.findByRole('heading', { name: P.manage.status.cancelled })).toBeInTheDocument()
    expect(api.cancel).toHaveBeenCalledOnce()
    expect(screen.getByRole('link', { name: P.manage.rebook })).toHaveAttribute('href', '/rdv/demo-cdb')
    expect(screen.getByRole('link', { name: 'Appeler le +223 00 21 00 01' })).toHaveAttribute(
      'href',
      'tel:+22300210001',
    )
  })

  it('gives the facility’s number and directions to it', async () => {
    render(<ManagePage api={fakeApi({ ...booked, latitude: 12.6392, longitude: -8.0029 })} />)
    await screen.findByRole('heading', { name: P.manage.status.booked })
    expect(screen.getByRole('link', { name: P.directions })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/directions?route=%3B12.6392%2C-8.0029',
    )
    cleanup()
    // No coords: directions fall back to address lookup.
    render(<ManagePage api={fakeApi({ ...booked, city: 'Bamako' })} />)
    await screen.findByRole('heading', { name: P.manage.status.booked })
    expect(screen.getByRole('link', { name: P.directions })).toHaveAttribute(
      'href',
      'https://www.openstreetmap.org/directions?to=1%20avenue%20de%20la%20Paix%2C%20Bamako',
    )
  })

  it('moves to another free time of the same clinician, and says the desk will confirm', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-12T08:00:00') })
    const api = fakeApi(booked)
    render(<ManagePage api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: P.manage.move }))
    fireEvent.click(await screen.findByRole('button', { name: /mercredi 14 octobre/ }))
    fireEvent.click(await screen.findByRole('button', { name: '10:00' }))
    fireEvent.click(screen.getByRole('button', { name: P.manage.moveYes }))
    expect(await screen.findByRole('heading', { name: P.manage.pendingMoveTitle })).toBeInTheDocument()
    expect(screen.getByText(P.manage.pendingMove)).toBeInTheDocument()
    expect(api.move).toHaveBeenCalledWith('2026-10-14T10:00:00')
  })

  it('shows a move waiting for the desk as the new time, instead of the old one', async () => {
    const pending = {
      ...booked,
      changeUntil: null,
      pending: { kind: 'move' as const, start: '2026-10-15T11:00:00', end: '2026-10-15T11:20:00' },
    }
    render(<ManagePage api={fakeApi(pending)} />)
    expect(await screen.findByRole('heading', { name: P.manage.pendingMoveTitle })).toBeInTheDocument()
    expect(screen.getByText('jeudi 15 octobre à 11:00')).toBeInTheDocument()
    expect(screen.getByText('À la place du mardi 13 octobre à 09:00')).toBeInTheDocument()
    expect(screen.getByText(P.manage.pendingMove)).toBeInTheDocument()
    // Pending desk move: no further move/cancel actions.
    expect(screen.queryByRole('button', { name: P.manage.move })).not.toBeInTheDocument()
    expect(screen.queryByText(/trop tard/)).not.toBeInTheDocument()
  })

  it('opens the times again on the day the patient was looking at when theirs was taken', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-12T08:00:00') })
    // Fixture: free Wednesday slot each week.
    const twoWeeks = (from: string): Availability => {
      const shown = week(from)
      return {
        ...shown,
        days: shown.days.map((d) => ({
          ...d,
          slots:
            d.date.endsWith('-14') || d.date.endsWith('-21')
              ? [{ start: `${d.date}T10:00:00`, end: `${d.date}T10:20:00`, clinicianIds: ['dr'] }]
              : [],
        })),
      }
    }
    const api = fakeApi(booked, {
      availability: vi.fn(async (from: string) => twoWeeks(from)),
      move: vi.fn(async () => Promise.reject(new BookingApiError('booking.slot_taken'))),
    })
    render(<ManagePage api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: P.manage.move }))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(P.nextWeek) }))
    fireEvent.click(await screen.findByRole('button', { name: /mercredi 21 octobre/ }))
    fireEvent.click(await screen.findByRole('button', { name: '10:00' }))
    fireEvent.click(screen.getByRole('button', { name: P.manage.moveYes }))
    expect(await screen.findByText(P.errors.slotTaken)).toBeInTheDocument()
    // Reopen on the day that was taken, not today.
    expect(await screen.findByRole('region', { name: /mercredi 21 octobre/ })).toBeInTheDocument()
    expect(api.availability).toHaveBeenLastCalledWith('2026-10-19')
  })

  it('says to call once the cutoff has passed', async () => {
    render(<ManagePage api={fakeApi({ ...booked, changeUntil: null })} />)
    expect(
      await screen.findByText(P.manage.tooLate.replace('{phone}', '+223 00 21 00 01')),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: P.manage.cancel })).not.toBeInTheDocument()
  })

  it('says a cancellation already waits for the desk', async () => {
    render(<ManagePage api={fakeApi({ ...booked, changeUntil: null, pending: { kind: 'cancel' } })} />)
    expect(await screen.findByText(P.manage.pendingCancel)).toBeInTheDocument()
  })

  it('says plainly when the link leads nowhere, and offers the directory rather than a retry', async () => {
    render(<ManagePage api={null} />)
    expect(screen.getByText(P.manage.notFound)).toBeInTheDocument()
    cleanup()
    const api = fakeApi(booked, {
      view: vi.fn(async () => Promise.reject(new BookingApiError('manage.not_found'))),
    })
    render(<ManagePage api={api} />)
    expect(await screen.findByText(P.manage.notFound)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: P.retry })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: P.directory.title })).toHaveAttribute('href', '/annuaire')
  })

  it('offers to try again when the facility could not be reached', async () => {
    const api = fakeApi(booked, {
      view: vi.fn(async () => Promise.reject(new BookingApiError('offline'))),
    })
    render(<ManagePage api={api} />)
    expect(await screen.findByText(P.errors.offline)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: P.retry })).toBeInTheDocument()
  })
})

describe('the patient pages’ addresses', () => {
  it('reads a manage link and tells it from the booking page', () => {
    expect(manageTokenFromPath('/r/abcdefghijklmnopqrstuv')).toBe('abcdefghijklmnopqrstuv')
    expect(manageTokenFromPath('/r/short')).toBe('')
    expect(patientPageOf('/r/abcdefghijklmnopqrstuv')).toBe('manage')
    expect(patientPageOf('/rdv/demo-cdb')).toBe('booking')
  })
})
