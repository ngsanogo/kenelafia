// @vitest-environment jsdom
import { clearSyncToken, saveSyncToken } from '@/sync/config'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Appointment, Patient, User } from '@kenelafia/domain/entities'
import { SINGLETON } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import { ReadGuard } from '@/auth/readGuard'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { S } from '@/i18n'
import { createAppointment } from '@/repo/appointments'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { buildPatientIndex } from '@/repo/patientIndex'
import { createMotive } from '@/repo/visitMotives'
import { defaultAgendaSettings, saveAgenda } from '@/repo/practitionerAgendas'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { AgendaView } from './AgendaView'

/**
 * The agenda as the desk and the clinicians use it, over a real sealed database read under the
 * signed-in role's read guard — the conditions of the running app, where a read a role may not make
 * throws instead of quietly returning nothing.
 *
 * The clock is pinned to Wednesday 14 October 2026, 10:00, on the workstation's own zone: "today",
 * "now" and which appointments lie in the past all derive from it.
 */

const SITE = 'site-1'
const DOCTOR: Pick<User, 'id' | 'name' | 'username' | 'role'> = {
  id: 'dr-diallo',
  name: 'Dr Amadou Diallo',
  username: 'medecin',
  role: 'Physician',
}
const MIDWIFE: Pick<User, 'id' | 'name' | 'username' | 'role'> = {
  id: 'sf-sidibe',
  name: 'Fatoumata Sidibé',
  username: 'sagefemme',
  role: 'Midwife',
}
const SECRETARY: Pick<User, 'id' | 'name' | 'username' | 'role'> = {
  id: 'sec-coulibaly',
  name: 'Mariam Coulibaly',
  username: 'secretaire',
  role: 'MedicalSecretary',
}

let counter = 0
let db: KenelafiaDB
let repos: Repositories
let readGuard: ReadGuard
let kp: SessionKeyProvider

const admin: WriteContext = { siteId: SITE, deviceId: 'dev-1', userId: 'admin', role: 'ItAdmin' }

function ctxOf(user: Pick<User, 'id' | 'role'>): WriteContext {
  return { siteId: SITE, deviceId: 'dev-1', userId: user.id, role: user.role }
}

function sessionOf(user: Pick<User, 'id' | 'name' | 'username' | 'role'>): Session {
  return { user: { ...user }, ctx: ctxOf(user), permissionOverrides: undefined } as unknown as Session
}

/** The desk's screen is wide: the chosen appointment shows beside the register. */
function wideScreen(): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

/** A window of this width: each `min-width` query answers as the browser would. */
function screenOf(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity) <= width,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

/** The server answers the online bookings the test gives it, and nothing else exists. */
function serverWithBookings(bookings: unknown[]): void {
  // An enrolled workstation: the desk reads the server's waiting bookings.
  saveSyncToken('device-token', SITE)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (String(url).endsWith('/api/v1/facility/online-bookings')) {
        return new Response(JSON.stringify({ bookings }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }),
  )
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-14T10:00:00'))
  db = openDb(`test-agenda-view-${counter++}`)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  readGuard = new ReadGuard()
  // Seeded by the administrator; each test then signs in as the role it is about.
  readGuard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
  repos = makeRepositories(db, kp, readGuard)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: SITE,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: '2026-01-01T00:00:00Z',
    enrolledBy: 'admin',
    enabledPrograms: ['general-medicine', 'vitals'],
  })
  for (const user of [DOCTOR, MIDWIFE, SECRETARY]) await repos.users.create({ ...user }, admin)
  await saveAgenda(repos, DOCTOR.id, defaultAgendaSettings(), admin)
  wideScreen()
  serverWithBookings([])
})

afterEach(async () => {
  cleanup()
  clearSyncToken(SITE)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  db.close()
  await db.delete()
})

async function patient(family: string, given: string, extra: Partial<Patient> = {}): Promise<Patient> {
  return repos.patients.create(
    {
      family,
      given: [given],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
      ...extra,
    },
    admin,
  )
}

async function booked(
  patientId: string,
  scheduledStart: string,
  extra: Partial<Parameters<typeof createAppointment>[2]> = {},
): Promise<Appointment> {
  return createAppointment(
    db,
    repos,
    { patientId, programId: 'general-medicine', scheduledStart, practitionerId: DOCTOR.id, ...extra },
    admin,
  )
}

/** Render the agenda signed in as `user`, the read guard set to their role. */
async function renderAgenda(user: Pick<User, 'id' | 'name' | 'username' | 'role'>) {
  readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const patientIndex = await buildPatientIndex(db, kp)
  const rt = { db, repos, readGuard, keyProvider: kp, patientIndex } as unknown as AppRuntime
  const onOpenPatient = vi.fn()
  const onStartAppointment = vi.fn()
  render(
    <AgendaView
      rt={rt}
      session={sessionOf(user)}
      onOpenPatient={onOpenPatient}
      onStartAppointment={onStartAppointment}
    />,
  )
  return { rt, onOpenPatient, onStartAppointment }
}

function press(button: HTMLElement): void {
  fireEvent.pointerDown(button)
  fireEvent.pointerUp(button)
  fireEvent.click(button)
}

/** The detail beside the register. */
function detail(): HTMLElement {
  return screen.getByRole('complementary', { name: S.appointment.title })
}

describe('AgendaView — the chosen appointment follows what happened to it', () => {
  it('re-reads the appointment after a check-in: the detail no longer offers to check the patient in', async () => {
    const awa = await patient('Traoré', 'Awa')
    await booked(awa.id, '2026-10-14T11:00:00')
    await renderAgenda(SECRETARY)

    const checkIn = await within(await screen.findByRole('complementary')).findByRole('button', {
      name: new RegExp(S.appointment.checkIn),
    })
    press(checkIn)

    // The row and the detail say the same thing: arrived at 10:00, nothing left to check in.
    await waitFor(() =>
      expect(within(detail()).getByText(S.agenda.checkedInAt('10:00'))).toBeInTheDocument(),
    )
    expect(
      within(detail()).queryByRole('button', { name: new RegExp(S.appointment.checkIn) }),
    ).toBeNull()
    const row = screen.getByRole('button', { name: 'Traoré Awa' }).closest('tr') as HTMLElement
    expect(within(row).getByText(S.agenda.checkedInAt('10:00'))).toBeInTheDocument()
  })
})

describe('AgendaView — the chosen appointment never covers the register', () => {
  it('opens it in a sheet on a 1,100 px laptop, where beside the register it would cover its columns', async () => {
    screenOf(1100)
    const awa = await patient('Traoré', 'Awa')
    await booked(awa.id, '2026-10-14T11:00:00')
    await renderAgenda(SECRETARY)

    press(await screen.findByRole('button', { name: 'Traoré Awa' }))
    expect(await screen.findByRole('dialog')).toHaveTextContent('Traoré Awa')
    expect(screen.queryByRole('complementary', { name: S.appointment.title })).toBeNull()
  })

  it('shows it beside the register from 1,200 px, where both keep their room', async () => {
    screenOf(1200)
    const awa = await patient('Traoré', 'Awa')
    await booked(awa.id, '2026-10-14T11:00:00')
    await renderAgenda(SECRETARY)

    press(await screen.findByRole('button', { name: 'Traoré Awa' }))
    expect(await within(detail()).findByText('Traoré Awa')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('AgendaView — patients are booked with the people who receive them', () => {
  it('offers the desk no agenda of its own and books with nobody until the desk chooses', async () => {
    await patient('Keïta', 'Awa')
    await renderAgenda(SECRETARY)

    const filter = await screen.findByRole('combobox', { name: S.agenda.practitionerFilter })
    const offered = within(filter)
      .getAllByRole('option')
      .map((o) => o.textContent)
    expect(offered).toEqual([S.agenda.filterAllPractitioners, DOCTOR.name, MIDWIFE.name])

    press(screen.getAllByRole('button', { name: new RegExp(S.agenda.bookNew) })[0])
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('searchbox', { name: S.agenda.searchPatient }), {
      target: { value: 'Keïta' },
    })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Keïta Awa/ }))
    fireEvent.click(await within(dialog).findByRole('button', { name: /Consultation générale/ }))

    const form = await screen.findByRole('dialog')
    const practitioner = await within(form).findByRole('combobox', {
      name: new RegExp(S.appointment.practitioner),
    })
    expect(practitioner).toHaveValue('')
    expect(
      within(practitioner)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      S.appointment.practitionerChoose,
      `${DOCTOR.name} (Médecin)`,
      `${MIDWIFE.name} (Sage-femme)`,
    ])

    press(within(form).getByRole('button', { name: S.appointment.book }))
    expect(await within(form).findByText(S.appointment.practitionerRequired)).toBeInTheDocument()
    expect(await db.appointments.count()).toBe(0)
  })

  it('starts a clinician on their own agenda', async () => {
    await patient('Keïta', 'Awa')
    await renderAgenda(DOCTOR)

    const filter = await screen.findByRole('combobox', { name: S.agenda.practitionerFilter })
    expect(within(filter).getByRole('option', { name: S.agenda.filterMyAgenda })).toBeInTheDocument()

    press(screen.getAllByRole('button', { name: new RegExp(S.agenda.bookNew) })[0])
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('searchbox', { name: S.agenda.searchPatient }), {
      target: { value: 'Keïta' },
    })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Keïta Awa/ }))
    fireEvent.click(await within(dialog).findByRole('button', { name: /Consultation générale/ }))
    const form = await screen.findByRole('dialog')
    expect(
      await within(form).findByRole('combobox', { name: new RegExp(S.appointment.practitioner) }),
    ).toHaveValue(DOCTOR.id)
  })
})

describe('AgendaView — the acts the moment allows', () => {
  it('offers no "mark absent" for a patient already checked in, and offers it for one who never came', async () => {
    const awa = await patient('Traoré', 'Awa')
    const fanta = await patient('Diarra', 'Fanta')
    await booked(fanta.id, '2026-10-14T08:00:00')
    const arrived = await booked(awa.id, '2026-10-14T09:00:00')
    await repos.appointments.update(
      arrived.id,
      { status: 'checked-in', checkedInAt: '2026-10-14T08:55:00.000' },
      admin,
    )
    await renderAgenda(SECRETARY)

    // The day opens on the patient waiting: arrived, so not absent.
    await waitFor(() =>
      expect(within(detail()).getByText(S.agenda.checkedInAt('08:55'))).toBeInTheDocument(),
    )
    expect(within(detail()).queryByRole('button', { name: S.appointment.markNoShow })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Diarra Fanta' }))
    expect(
      await within(detail()).findByRole('button', { name: S.appointment.markNoShow }),
    ).toBeInTheDocument()
  })

  it('checks a patient in on the day of the visit only', async () => {
    const awa = await patient('Traoré', 'Awa')
    await booked(awa.id, '2026-10-16T09:00:00')
    await renderAgenda(SECRETARY)

    fireEvent.click(await screen.findByRole('button', { name: /vendredi 16 octobre/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Traoré Awa' }))
    expect(await within(detail()).findByText('Planifié')).toBeInTheDocument()
    expect(
      within(detail()).queryByRole('button', { name: new RegExp(S.appointment.checkIn) }),
    ).toBeNull()
    // Neither is a visit two days ahead "missed".
    expect(within(detail()).queryByRole('button', { name: S.appointment.markNoShow })).toBeNull()
  })
})

/** An online booking as the server lists it to the desk. */
function online(start: string, end: string, code: string, given: string, family: string) {
  return {
    id: crypto.randomUUID(),
    practitionerId: DOCTOR.id,
    start,
    end,
    confirmationCode: code,
    returning: false,
    smsReminders: false,
    identity: { family, given, phone: '00 12 34 56' },
  }
}

describe('AgendaView — online bookings still to attach hold their time', () => {
  it('shows a booking waiting for a chart in its day, with its way to a chart', async () => {
    serverWithBookings([
      online('2026-10-15T09:15:00', '2026-10-15T09:35:00', 'A2EHF4LY', 'Oumar', 'Sangaré'),
    ])
    await renderAgenda(SECRETARY)

    // Thursday is not "aucun": the week strip counts the booking.
    const thursday = await screen.findByRole('button', { name: /jeudi 15 octobre 2026, 1 rendez-vous/ })
    fireEvent.click(thursday)
    const row = (await screen.findByText('Oumar Sangaré')).closest('tr') as HTMLElement
    expect(within(row).getByText(S.booking.pendingStatus)).toBeInTheDocument()
    expect(within(row).getByText('09:15')).toBeInTheDocument()

    press(within(row).getByRole('button', { name: `${S.booking.attachOpen}, Oumar Sangaré` }))
    const dialog = await screen.findByRole('dialog', { name: S.booking.attachDialogTitle })
    expect(
      await within(dialog).findByRole('button', { name: S.booking.attachCreate }),
    ).toBeInTheDocument()
  })

  it('warns the desk booking a second patient on a time a patient booked online', async () => {
    serverWithBookings([
      online('2026-10-14T15:00:00', '2026-10-14T15:20:00', 'EFXFAB39', 'Salimata', 'Dembélé'),
    ])
    await patient('Traoré', 'Modibo', { gender: 'male' })
    await renderAgenda(SECRETARY)
    await screen.findByText('Salimata Dembélé')

    press(screen.getAllByRole('button', { name: new RegExp(S.agenda.bookNew) })[0])
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('searchbox', { name: S.agenda.searchPatient }), {
      target: { value: 'Traoré' },
    })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Traoré Modibo/ }))
    fireEvent.click(await within(dialog).findByRole('button', { name: /Consultation générale/ }))
    const form = await screen.findByRole('dialog')
    fireEvent.change(
      await within(form).findByRole('combobox', { name: new RegExp(S.appointment.practitioner) }),
      { target: { value: DOCTOR.id } },
    )
    fireEvent.change(within(form).getByLabelText(new RegExp(S.appointment.time)), {
      target: { value: '15:00' },
    })

    const warning = await within(form).findByText(S.appointment.conflictTitle(1))
    expect(warning.closest('[role="status"]')).toHaveTextContent(
      `15:00 — Salimata Dembélé — ${S.booking.pendingRow}`,
    )
  })

  it('opens the booking a patient’s confirmation code names, typed as the patient reads it', async () => {
    serverWithBookings([
      online('2026-10-14T15:00:00', '2026-10-14T15:20:00', 'EFXFAB39', 'Salimata', 'Dembélé'),
    ])
    await renderAgenda(SECRETARY)
    await screen.findByText('Salimata Dembélé')

    fireEvent.change(screen.getByRole('textbox', { name: S.booking.codeLabel }), {
      target: { value: 'efx fab39' },
    })
    press(screen.getByRole('button', { name: S.booking.codeFind }))
    const dialog = await screen.findByRole('dialog', { name: S.booking.attachDialogTitle })
    expect(await within(dialog).findByText(/Salimata Dembélé · /)).toBeInTheDocument()
  })

  it('finds an online booking already attached by its code, and selects its appointment', async () => {
    const awa = await patient('Dembélé', 'Salimata')
    await booked(awa.id, '2026-10-16T10:00:00', { notes: 'online:EFXFAB39' })
    await renderAgenda(SECRETARY)

    fireEvent.change(await screen.findByRole('textbox', { name: S.booking.codeLabel }), {
      target: { value: 'EFXFAB39' },
    })
    press(screen.getByRole('button', { name: S.booking.codeFind }))
    expect(await within(detail()).findByText('Dembélé Salimata')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: /vendredi 16 octobre 2026/i }),
    ).toBeInTheDocument()
  })

  it('warns that an absence covers a patient already in the waiting room, and lists who', async () => {
    const awa = await patient('Traoré', 'Awa')
    const arrived = await booked(awa.id, '2026-10-14T11:00:00')
    await repos.appointments.update(
      arrived.id,
      { status: 'checked-in', checkedInAt: '2026-10-14T09:50:00.000' },
      admin,
    )
    await renderAgenda(SECRETARY)
    await screen.findByText('Traoré Awa')

    press(screen.getByRole('button', { name: new RegExp(S.unavailability.manage) }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('combobox', { name: S.appointment.practitioner }), {
      target: { value: DOCTOR.id },
    })
    const warning = await within(dialog).findByText(S.unavailability.covers(1))
    expect(warning.closest('[role="status"]')).toHaveTextContent(
      `Traoré Awa (${S.agenda.checkedInAt('09:50')})`,
    )
  })
})

describe('AgendaView — the desk books a motive, never a clinical programme', () => {
  it('goes from the patient straight to the motive, and the motive decides the programme', async () => {
    await createMotive(repos, { label: 'Consultation', durationMinutes: 20, audience: 'public' }, admin)
    const tension = await createMotive(
      repos,
      { label: 'Prise de tension', durationMinutes: 10, audience: 'staff', programId: 'vitals' },
      admin,
    )
    const modibo = await patient('Traoré', 'Modibo', { gender: 'male', birthDate: '1980-01-01' })
    await renderAgenda(SECRETARY)

    press((await screen.findAllByRole('button', { name: new RegExp(S.agenda.bookNew) }))[0])
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByRole('searchbox', { name: S.agenda.searchPatient }), {
      target: { value: 'Traoré' },
    })
    fireEvent.click(await within(dialog).findByRole('button', { name: /Traoré Modibo/ }))

    // No programme to choose — antenatal care is not offered to a man of 46 — but the motives.
    const form = await screen.findByRole('dialog')
    const motive = await within(form).findByRole('combobox', { name: S.appointment.motive })
    expect(screen.queryByText(S.agenda.bookPickProgram)).toBeNull()
    // One word per thing: the motive list is "Motif", the free text is "Note".
    expect(within(form).getByRole('textbox', { name: S.appointment.reason })).toBeInTheDocument()
    expect(S.appointment.reason).not.toMatch(/Motif/)

    fireEvent.change(motive, { target: { value: tension.id } })
    fireEvent.change(
      within(form).getByRole('combobox', { name: new RegExp(S.appointment.practitioner) }),
      {
        target: { value: DOCTOR.id },
      },
    )
    press(within(form).getByRole('button', { name: S.appointment.book }))
    await waitFor(async () => expect(await db.appointments.count()).toBe(1))
    const [row] = await db.appointments.toArray()
    const written = await repos.appointments.get(row.id)
    expect(written).toMatchObject({
      patientId: modibo.id,
      programId: 'vitals',
      motiveId: tension.id,
      practitionerId: DOCTOR.id,
    })
  })
})
