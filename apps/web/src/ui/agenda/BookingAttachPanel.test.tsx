// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import type { StaffBooking } from '@kenelafia/api-contract'
import type { Patient } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { S } from '@/i18n'
import { createAppointment } from '@/repo/appointments'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories, type Repositories } from '@/repo/repositories'

// The claim and the import go to the server: the attach itself is stubbed at that edge.
const attachPending = vi.hoisted(() => vi.fn())
vi.mock('@/booking/attach', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/booking/attach')>()),
  attachPending,
}))
const motives = [{ id: 'motive-1', label: 'Consultation', active: true }]
vi.mock('@/repo/visitMotives', () => ({ listMotives: vi.fn(async () => motives) }))

import { BookingAttachPanel } from './BookingAttachPanel'

const booking: StaffBooking = {
  id: '11111111-1111-4111-8111-111111111111',
  practitionerId: 'prac-1',
  motiveId: 'motive-1',
  start: '2026-10-06T09:00:00',
  end: '2026-10-06T09:30:00',
  confirmationCode: 'ABCD2345',
  returning: false,
  smsReminders: true,
  identity: { family: 'Traoré', given: 'Awa', phone: '+223 00 00 00 01', reason: 'Toux' },
}

function chart(fields: Partial<Patient>): Patient {
  return {
    id: 'patient-9',
    kind: 'Patient',
    family: 'Traore',
    given: ['Awa'],
    gender: 'female',
    birthDate: '1990-04-12',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    readableId: 'CAB-2600016',
    ...fields,
  } as Patient
}

function press(button: HTMLElement): void {
  fireEvent.pointerDown(button)
  fireEvent.pointerUp(button)
  fireEvent.click(button)
}

let counter = 0
let db: KenelafiaDB
let repos: Repositories

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-05T10:00:00'))
  db = openDb(`test-booking-attach-panel-${counter++}`)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, keys)
})

afterEach(async () => {
  cleanup()
  attachPending.mockReset()
  vi.useRealTimers()
  db.close()
  await Dexie.delete(db.name)
})

function renderPanel(findDuplicates: () => unknown[] = () => [], bookings = [booking]) {
  const rt = { db, repos, patientIndex: { findDuplicates } } as unknown as AppRuntime
  const onAttached = vi.fn()
  render(
    <BookingAttachPanel
      rt={rt}
      session={{} as Session}
      siteId="site-1"
      bookings={bookings}
      practitionerNames={new Map([['prac-1', 'Dr Awa']])}
      onAttached={onAttached}
    />,
  )
  return { rt, onAttached }
}

describe('BookingAttachPanel', () => {
  it('says what was booked and what the patient answered, and attaches only on a press', async () => {
    attachPending.mockResolvedValue(undefined)
    const { rt, onAttached } = renderPanel(() => [{ patient: chart({}), match: { reasons: [] } }])

    expect(await screen.findByText(/Awa Traoré/)).toBeInTheDocument()
    expect(
      screen.getByText(
        [S.booking.attachNewPatient, S.booking.attachSmsAsked].reduce(
          (line, fact) => `${line} · ${fact}`,
          'Consultation',
        ),
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(/Toux/)).toBeInTheDocument()
    expect(attachPending).not.toHaveBeenCalled()

    press(screen.getByRole('button', { name: 'Rattacher à Traore Awa' }))
    await vi.waitFor(() => expect(onAttached).toHaveBeenCalledOnce())
    expect(attachPending).toHaveBeenCalledWith(
      rt,
      {},
      'site-1',
      booking,
      { kind: 'existing', patientId: 'patient-9' },
      motives,
    )
  })

  it('shows the sex, the age and the record number beside each suggested chart', async () => {
    renderPanel(() => [{ patient: chart({}), match: { reasons: [] } }])
    expect(
      await screen.findByText(S.booking.attachCandidateFacts('Féminin · 36 ans · CAB-2600016')),
    ).toBeInTheDocument()
  })

  it('does not attach in one press a chart whose given name, sex or birth date contradicts', async () => {
    attachPending.mockResolvedValue(undefined)
    // "Race Keïta", a man, born 2001 — suggested on the family name: Keïta Awa, a woman, born 1990.
    const raceKeita: StaffBooking = {
      ...booking,
      identity: {
        family: 'Keïta',
        given: 'Race',
        gender: 'male',
        birthDate: '2001-02-03',
        phone: '+223 00 00 00 02',
      },
    }
    const { rt } = renderPanel(
      () => [{ patient: chart({ family: 'Keïta' }), match: { reasons: [] } }],
      [raceKeita],
    )

    const row = (await screen.findByText(/Féminin · 36 ans/)).closest('li') as HTMLElement
    expect(within(row).queryByRole('button', { name: /^Rattacher à/ })).toBeNull()
    expect(
      within(row).getByText(
        S.booking.attachMismatch(
          [
            S.booking.attachMismatchGiven,
            S.booking.attachMismatchGender,
            S.booking.attachMismatchBirthDate,
          ].join(', '),
        ),
      ),
    ).toBeInTheDocument()

    // The desk may still decide it is the same person: a press to see the choice, a press to make it.
    press(within(row).getByRole('button', { name: 'Keïta Awa' }))
    expect(attachPending).not.toHaveBeenCalled()
    press(await within(row).findByRole('button', { name: 'Rattacher quand même à Keïta Awa' }))
    await vi.waitFor(() =>
      expect(attachPending).toHaveBeenCalledWith(
        rt,
        {},
        'site-1',
        raceKeita,
        { kind: 'existing', patientId: 'patient-9' },
        motives,
      ),
    )
  })

  it('warns that the desk already booked someone with the clinician at that time', async () => {
    const other = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Modibo'],
        gender: 'male',
        birthDate: '1970-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      { siteId: 'site-1', deviceId: 'd', userId: 'u', role: 'ItAdmin' },
    )
    await createAppointment(
      db,
      repos,
      {
        patientId: other.id,
        programId: 'general-medicine',
        scheduledStart: '2026-10-06T09:00:00',
        practitionerId: 'prac-1',
      },
      { siteId: 'site-1', deviceId: 'd', userId: 'u', role: 'ItAdmin' },
    )
    renderPanel()
    const warning = await screen.findByText(S.appointment.conflictTitle(1))
    expect(warning.closest('[role="status"]')).toHaveTextContent('Traoré Modibo')
  })

  it('asks the desk for the birth date the patient did not give before creating a chart', async () => {
    attachPending.mockResolvedValue(undefined)
    const { rt } = renderPanel()

    press(await screen.findByRole('button', { name: S.booking.attachCreate }))
    const dialog = await screen.findByRole('dialog')
    press(within(dialog).getByRole('button', { name: S.booking.attachCreate }))
    expect(await within(dialog).findByText(S.booking.attachBirthDateRequired)).toBeInTheDocument()
    expect(attachPending).not.toHaveBeenCalled()

    fireEvent.change(within(dialog).getByLabelText(new RegExp(S.patient.birthDate)), {
      target: { value: '1990-04-12' },
    })
    fireEvent.change(within(dialog).getByRole('combobox', { name: S.patient.gender }), {
      target: { value: 'female' },
    })
    press(within(dialog).getByRole('button', { name: S.booking.attachCreate }))
    await vi.waitFor(() =>
      expect(attachPending).toHaveBeenCalledWith(
        rt,
        {},
        'site-1',
        booking,
        { kind: 'new', birthDate: '1990-04-12', gender: 'female' },
        motives,
      ),
    )
  })

  it('creates the chart at once when the patient gave a birth date', async () => {
    const withBirthDate = { ...booking, identity: { ...booking.identity, birthDate: '1988-01-02' } }
    attachPending.mockResolvedValue(undefined)
    const { rt } = renderPanel(() => [], [withBirthDate])

    press(await screen.findByRole('button', { name: S.booking.attachCreate }))
    await vi.waitFor(() =>
      expect(attachPending).toHaveBeenCalledWith(
        rt,
        {},
        'site-1',
        withBirthDate,
        { kind: 'new', birthDate: '1988-01-02', gender: 'unknown' },
        motives,
      ),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('says who booked for a relative, and does not match charts on the booker’s number', async () => {
    const forChild: StaffBooking = {
      ...booking,
      identity: {
        family: 'Traoré',
        given: 'Fanta',
        phone: '+223 00 00 00 01',
        birthDate: '2021-03-02',
        bookedBy: { family: 'Traoré', given: 'Awa' },
      },
    }
    const findDuplicates = vi.fn(() => [])
    renderPanel(findDuplicates, [forChild])
    expect(
      await screen.findByText(S.booking.attachBookedBy.replace('{name}', 'Awa Traoré')),
    ).toBeInTheDocument()
    expect(findDuplicates).toHaveBeenCalledWith({
      family: 'Traoré',
      given: ['Fanta'],
      birthDate: '2021-03-02',
      birthDatePrecision: 'day',
      gender: undefined,
      phone: undefined,
    })
  })

  it('renders nothing when no booking is waiting', async () => {
    renderPanel(() => [], [])
    await vi.waitFor(() => expect(screen.queryByText(S.booking.attachTitle)).not.toBeInTheDocument())
  })
})
