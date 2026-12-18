// @vitest-environment jsdom
import { clearSyncToken, saveSyncToken } from '@/sync/config'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { Patient, User } from '@kenelafia/domain/entities'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import { ReadGuard } from '@/auth/readGuard'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { S } from '@/i18n'
import { listAccessLog } from '@/repo/accessLog'
import { cancelAppointment, createAppointment } from '@/repo/appointments'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { buildPatientIndex } from '@/repo/patientIndex'
import { mergePatients } from '@/repo/patients'
import { defaultAgendaSettings, saveAgenda } from '@/repo/practitionerAgendas'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { PatientDetail } from './PatientDetail'

/** Desk chart under the desk read guard (clinical reads throw). Clock pinned to 2026-10-14 10:00. */

type Person = Pick<User, 'id' | 'name' | 'username' | 'role'>
const SITE = 'site-1'
const DOCTOR: Person = { id: 'dr', name: 'Dr Amadou Diallo', username: 'medecin', role: 'Physician' }
const SECRETARY: Person = {
  id: 'sec',
  name: 'Mariam Coulibaly',
  username: 'secretaire',
  role: 'MedicalSecretary',
}
const admin: WriteContext = { siteId: SITE, deviceId: 'dev-1', userId: 'admin', role: 'ItAdmin' }

let counter = 0
let db: KenelafiaDB
let repos: Repositories
let readGuard: ReadGuard
let kp: SessionKeyProvider
let site: SiteSingleton
let awa: Patient

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-14T10:00:00'))
  db = openDb(`test-patient-detail-desk-${counter++}`)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  readGuard = new ReadGuard()
  readGuard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
  repos = makeRepositories(db, kp, readGuard)
  site = {
    key: SINGLETON.site,
    siteId: SITE,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: '2026-01-01T00:00:00Z',
    enrolledBy: 'admin',
    enabledPrograms: ['general-medicine'],
  }
  await db.singletons.put(site)
  for (const user of [DOCTOR, SECRETARY]) await repos.users.create({ ...user }, admin)
  await saveAgenda(repos, DOCTOR.id, defaultAgendaSettings(), admin)
  awa = await repos.patients.create(
    {
      family: 'Dembélé',
      given: ['Salimata'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    admin,
  )
})

afterEach(async () => {
  // Drain mount-time best-effort reads and the access-log write.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  cleanup()
  clearSyncToken(SITE)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  db.close()
  await db.delete()
})

async function renderChart(user: Person, initialTab?: 'appointments', patientId = awa.id) {
  readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const patientIndex = await buildPatientIndex(db, kp)
  const rt = { db, repos, readGuard, keyProvider: kp, patientIndex } as unknown as AppRuntime
  const session = {
    user: { ...user },
    ctx: { siteId: SITE, deviceId: 'dev-1', userId: user.id, role: user.role },
    permissionOverrides: undefined,
  } as unknown as Session
  const onStartAppointment = vi.fn()
  const onStartProgram = vi.fn()
  render(
    <PatientDetail
      rt={rt}
      session={session}
      site={site}
      patientId={patientId}
      initialTab={initialTab}
      onEdit={() => {}}
      onBack={() => {}}
      onOpenPatient={() => {}}
      onStartAppointment={onStartAppointment}
      onStartProgram={onStartProgram}
      onOpenEncounter={() => {}}
      clinical={() => <p>Lanceur de consultation</p>}
    />,
  )
  return { onStartAppointment, onStartProgram }
}

function press(button: HTMLElement): void {
  fireEvent.pointerDown(button)
  fireEvent.pointerUp(button)
  fireEvent.click(button)
}

describe('the chart for a role without the clinical record', () => {
  it('opens the desk on Identité, without Résumé and without a single refusal on screen', async () => {
    await renderChart(SECRETARY)

    const identity = await screen.findByRole('tab', { name: S.patient.tabIdentity })
    expect(identity).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: S.patient.tabSummary })).toBeNull()
    expect(await screen.findByText(S.consent.purposeCare)).toBeInTheDocument()
    expect(screen.getByText(S.patient.birthDate)).toBeInTheDocument()
    expect(screen.queryByText(S.errors.forbidden)).toBeNull()
  })

  it('still opens a clinician on Résumé', async () => {
    await renderChart(DOCTOR)
    expect(await screen.findByRole('tab', { name: S.patient.tabSummary })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(await screen.findByText('Lanceur de consultation')).toBeInTheDocument()
  })
})

describe('the chart of a record merged into another', () => {
  it('opens the one that stays, with its allergies', async () => {
    const duplicate = await repos.patients.create(
      {
        family: 'Dembele',
        given: ['Salimata'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      admin,
    )
    await repos.patients.update(awa.id, { allergiesSummary: 'Pénicilline' }, admin)
    await mergePatients(db, repos, awa.id, duplicate.id, admin)

    await renderChart(DOCTOR, undefined, duplicate.id)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dembélé Salimata' }),
    ).toBeInTheDocument()
    expect(await screen.findByText(/Pénicilline/)).toBeInTheDocument()
    await waitFor(async () => {
      const opened = (await listAccessLog(db, 20, kp)).filter((e) => e.action === 'view-record')
      expect(opened.map((e) => e.targetId)).toEqual([awa.id])
    })
  })
})

describe('the chart’s appointments', () => {
  beforeEach(async () => {
    const today = await createAppointment(
      db,
      repos,
      {
        patientId: awa.id,
        programId: 'general-medicine',
        scheduledStart: '2026-10-14T11:00:00',
        practitionerId: DOCTOR.id,
      },
      admin,
    )
    const later = await createAppointment(
      db,
      repos,
      {
        patientId: awa.id,
        programId: 'general-medicine',
        scheduledStart: '2026-10-16T09:00:00',
        practitionerId: DOCTOR.id,
      },
      admin,
    )
    const cancelled = await createAppointment(
      db,
      repos,
      {
        patientId: awa.id,
        programId: 'general-medicine',
        scheduledStart: '2026-10-02T09:00:00',
        practitionerId: DOCTOR.id,
      },
      admin,
    )
    await cancelAppointment(db, repos, cancelled.id, admin, 'Voyage')
    expect([today.id, later.id]).toHaveLength(2)
  })

  it('offers the desk check-in for today only, no consultation, and says a cancelled visit was cancelled', async () => {
    await renderChart(SECRETARY, 'appointments')

    const upcoming = (await screen.findByRole('heading', { name: S.appointment.upcoming }))
      .parentElement as HTMLElement
    const rows = within(upcoming).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByRole('button', { name: S.appointment.checkIn })).toBeInTheDocument()
    expect(within(rows[1]).queryByRole('button', { name: S.appointment.checkIn })).toBeNull()
    expect(screen.queryByRole('button', { name: S.appointment.startVisit })).toBeNull()

    const past = screen.getByRole('heading', { name: S.appointment.past }).parentElement as HTMLElement
    expect(within(past).getByText(S.appointment.statusCancelled)).toBeInTheDocument()
    expect(within(past).getByText('Voyage')).toBeInTheDocument()
  })

  it('lets the desk book from the chart, the patient already chosen', async () => {
    await renderChart(SECRETARY, 'appointments')

    press(await screen.findByRole('button', { name: S.appointment.bookForPatient }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Dembélé Salimata')).toBeInTheDocument()
    expect(within(dialog).queryByRole('searchbox', { name: S.agenda.searchPatient })).toBeNull()
  })

  it('warns the desk booking from the chart on a time a patient booked online', async () => {
    // Enrolled workstation — desk can read waiting online bookings.
    saveSyncToken('device-token', SITE)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).endsWith('/api/v1/facility/online-bookings')
          ? new Response(
              JSON.stringify({
                bookings: [
                  {
                    id: '11111111-1111-4111-8111-111111111111',
                    practitionerId: DOCTOR.id,
                    start: '2026-10-14T15:00:00',
                    end: '2026-10-14T15:20:00',
                    confirmationCode: 'EFXFAB39',
                    returning: false,
                    smsReminders: false,
                    identity: { family: 'Keïta', given: 'Race', phone: '00 76 00 00' },
                  },
                ],
              }),
              { status: 200 },
            )
          : new Response('{}', { status: 404 }),
      ),
    )
    await renderChart(SECRETARY, 'appointments')
    press(await screen.findByRole('button', { name: S.appointment.bookForPatient }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(await within(dialog).findByRole('button', { name: /Consultation générale/ }))
    const form = await screen.findByRole('dialog')
    fireEvent.change(within(form).getByLabelText(new RegExp(S.appointment.time)), {
      target: { value: '15:00' },
    })
    const warning = await within(form).findByText(S.appointment.conflictTitle(1))
    expect(warning.closest('[role="status"]')).toHaveTextContent(`Race Keïta — ${S.booking.pendingRow}`)
  })

  it('offers a clinician to start the visit', async () => {
    await renderChart(DOCTOR, 'appointments')
    const upcoming = (await screen.findByRole('heading', { name: S.appointment.upcoming }))
      .parentElement as HTMLElement
    expect(within(upcoming).getAllByRole('button', { name: S.appointment.startVisit })).toHaveLength(2)
  })
})

describe('the chart’s “Start the visit”', () => {
  it('opens the visit of today’s appointment, in the programme the desk booked', async () => {
    const booked = await createAppointment(
      db,
      repos,
      {
        patientId: awa.id,
        programId: 'general-medicine',
        scheduledStart: '2026-10-14T11:00:00',
        practitionerId: DOCTOR.id,
      },
      admin,
    )
    const { onStartAppointment, onStartProgram } = await renderChart(DOCTOR)

    press(await screen.findByRole('button', { name: S.encounter.start }))

    await waitFor(() => expect(onStartAppointment).toHaveBeenCalledOnce())
    expect(onStartAppointment).toHaveBeenCalledWith(
      expect.objectContaining({ id: booked.id }),
      expect.objectContaining({ id: awa.id }),
      'general-medicine',
    )
    expect(onStartProgram).not.toHaveBeenCalled()
  })

  it('opens a general consultation when the patient has no appointment today', async () => {
    const { onStartAppointment, onStartProgram } = await renderChart(DOCTOR)

    press(await screen.findByRole('button', { name: S.encounter.start }))

    await waitFor(() => expect(onStartProgram).toHaveBeenCalledOnce())
    expect(onStartProgram).toHaveBeenCalledWith(
      expect.objectContaining({ id: awa.id }),
      'general-medicine',
    )
    expect(onStartAppointment).not.toHaveBeenCalled()
  })

  it('offers another programme second, as the list of programmes, starting nothing', async () => {
    const { onStartAppointment, onStartProgram } = await renderChart(DOCTOR, 'appointments')
    const start = await screen.findByRole('button', { name: S.encounter.start })
    const other = screen.getByRole('button', { name: S.encounter.otherProgram })
    expect(start.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    press(other)

    expect(await screen.findByText('Lanceur de consultation')).toBeInTheDocument()
    expect(onStartProgram).not.toHaveBeenCalled()
    expect(onStartAppointment).not.toHaveBeenCalled()
  })
})
