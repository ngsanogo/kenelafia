// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON } from '@kenelafia/domain/identity'
import { addCalendarDays, nowIso, todayLocalIso } from '@/core/clock'
import {
  checkInAppointment,
  createAppointment,
  markNoShowAppointment,
  updateAppointmentStatus,
} from '@/repo/appointments'
import { S } from '@/i18n'
import { formatDayMedium } from '../agenda/agendaFormat'
import { TodayAppointments } from './TodayAppointments'
import { inTimeZone } from '@/test/timeZone'
import type { AppRuntime } from '@/app/runtime'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

function makeRt(): AppRuntime {
  return { db, repos } as unknown as AppRuntime
}

beforeEach(async () => {
  db = openDb(`test-today-${dbCounter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
    enabledPrograms: ['vitals'],
  })
})

afterEach(async () => {
  cleanup()
  db.close()
  await db.delete()
})

describe('TodayAppointments', () => {
  it('names the patient and shows a local short date for a later slot', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const later = addCalendarDays(todayLocalIso(), 2)
    await createAppointment(
      db,
      repos,
      { patientId: patient.id, programId: 'vitals', scheduledStart: `${later}T09:15:00` },
      ctx,
    )
    await createAppointment(
      db,
      repos,
      {
        patientId: 'missing-patient',
        programId: 'vitals',
        scheduledStart: `${todayLocalIso()}T08:00:00`,
      },
      ctx,
    )

    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={vi.fn()}
        onStartAppointment={vi.fn()}
      />,
    )

    expect(await screen.findByText('Traoré Awa')).toBeInTheDocument()
    expect(screen.getByText(S.agenda.unknownPatient)).toBeInTheDocument()
    expect(screen.getByText(formatDayMedium(later))).toBeInTheDocument()
    expect(screen.queryByText(later)).not.toBeInTheDocument()
  })

  it('offers Accueillir on a today booked slot when onCheckIn is provided', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Keita',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '1988-06-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    await createAppointment(
      db,
      repos,
      {
        patientId: patient.id,
        programId: 'vitals',
        scheduledStart: `${todayLocalIso()}T10:00:00`,
      },
      ctx,
    )
    const onCheckIn = vi.fn()
    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={vi.fn()}
        onCheckIn={onCheckIn}
      />,
    )
    const btn = await screen.findByRole('button', { name: S.appointment.checkIn })
    btn.click()
    expect(onCheckIn).toHaveBeenCalledTimes(1)
  })

  it('lists an arrival once, with its arrival time, and lets a clinician start it', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Sidibé',
        given: ['Kadiatou'],
        gender: 'female',
        birthDate: '1999-02-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const a = await createAppointment(
      db,
      repos,
      { patientId: patient.id, programId: 'vitals', scheduledStart: `${todayLocalIso()}T10:30:00` },
      ctx,
    )
    await checkInAppointment(db, repos, a.id, ctx)
    const onStart = vi.fn()
    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={vi.fn()}
        onStartAppointment={onStart}
      />,
    )
    // One row per person: the name once, the status in words (drawn twice: phone and desk columns).
    expect(await screen.findAllByText('Sidibé Kadiatou')).toHaveLength(1)
    expect(screen.getAllByText(/^Accueilli à /).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: S.appointment.startVisit }))
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: a.id }), expect.anything())
  })

  it('does not start an arrival into a programme the site has not enabled', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Togola',
        given: ['Kadidia'],
        gender: 'female',
        birthDate: '1995-02-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const a = await createAppointment(
      db,
      repos,
      { patientId: patient.id, programId: 'vitals', scheduledStart: `${todayLocalIso()}T09:00:00` },
      ctx,
    )
    await checkInAppointment(db, repos, a.id, ctx)
    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['cpn']}
        onOpenPatient={vi.fn()}
        onStartAppointment={vi.fn()}
      />,
    )
    await screen.findByText('Togola Kadidia')
    expect(screen.queryByRole('button', { name: S.appointment.startVisit })).toBeNull()
  })

  it('keeps a finished visit in the day, with no action on it', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Diarra',
        given: ['Mariam'],
        gender: 'female',
        birthDate: '1990-02-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const a = await createAppointment(
      db,
      repos,
      { patientId: patient.id, programId: 'vitals', scheduledStart: `${todayLocalIso()}T08:00:00` },
      ctx,
    )
    await updateAppointmentStatus(db, repos, a.id, 'completed', ctx)
    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={vi.fn()}
        onStartAppointment={vi.fn()}
        onCheckIn={vi.fn()}
      />,
    )
    await screen.findByText('Diarra Mariam')
    expect(screen.getAllByText(S.appointment.statusCompleted).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: S.appointment.startVisit })).toBeNull()
    expect(screen.queryByRole('button', { name: S.appointment.checkIn })).toBeNull()
  })

  it('re-reads the day after a check-in, so the arrival shows at once', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Camara',
        given: ['Fanta'],
        gender: 'female',
        birthDate: '1993-02-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    await createAppointment(
      db,
      repos,
      { patientId: patient.id, programId: 'vitals', scheduledStart: `${todayLocalIso()}T11:00:00` },
      ctx,
    )
    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={vi.fn()}
        onCheckIn={(a) => checkInAppointment(db, repos, a.id, ctx).then(() => undefined)}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: S.appointment.checkIn }))
    await waitFor(() => expect(screen.getAllByText(/^Accueilli à /).length).toBeGreaterThan(0))
    expect(screen.queryByRole('button', { name: S.appointment.checkIn })).toBeNull()
  })

  it('shows a late booked slot and marks it no-show from the register', async () => {
    vi.setSystemTime(new Date(`${todayLocalIso()}T12:00:00`))
    try {
      const patient = await repos.patients.create(
        {
          family: 'Konaté',
          given: ['Salimata'],
          gender: 'female',
          birthDate: '1992-03-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        ctx,
      )
      const a = await createAppointment(
        db,
        repos,
        {
          patientId: patient.id,
          programId: 'vitals',
          scheduledStart: `${todayLocalIso()}T08:00:00`,
        },
        ctx,
      )
      render(
        <TodayAppointments
          rt={makeRt()}
          practitionerNames={new Map()}
          sitePrograms={['vitals']}
          onOpenPatient={vi.fn()}
          onMarkNoShow={(appt) => markNoShowAppointment(db, repos, appt.id, ctx).then(() => undefined)}
        />,
      )
      expect(await screen.findAllByText(S.dashboard.bookedLate)).toHaveLength(2)
      fireEvent.click(screen.getByRole('button', { name: S.appointment.markNoShow }))
      await waitFor(() =>
        expect(screen.getAllByText(S.appointment.statusNoShow).length).toBeGreaterThan(0),
      )
      const row = await db.appointments.get(a.id)
      expect(row?.status).toBe('no-show')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says what to do when the day is empty', async () => {
    const onOpenAgenda = vi.fn()
    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={vi.fn()}
        onOpenAgenda={onOpenAgenda}
      />,
    )
    expect(await screen.findByText(S.dashboard.noToday)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.dashboard.openAgenda }))
    expect(onOpenAgenda).toHaveBeenCalledTimes(1)
  })

  it('opens a clinician’s register on their own patients, the whole facility one press away', async () => {
    localStorage.clear()
    const make = (family: string) =>
      repos.patients.create(
        {
          family,
          given: ['Awa'],
          gender: 'female',
          birthDate: '1990-01-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        ctx,
      )
    const mine = await make('Coulibaly')
    const theirs = await make('Sangaré')
    const today = todayLocalIso()
    for (const [patient, practitionerId, hour] of [
      [mine, 'doctor-me', '09'],
      [theirs, 'doctor-other', '10'],
    ] as const) {
      await createAppointment(
        db,
        repos,
        {
          patientId: patient.id,
          programId: 'vitals',
          scheduledStart: `${today}T${hour}:00:00`,
          practitionerId,
        },
        ctx,
      )
    }

    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={() => {}}
        myUserId="doctor-me"
      />,
    )

    expect(await screen.findByRole('button', { name: /Coulibaly/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sangaré/ })).toBeNull()
    expect(screen.getByRole('button', { name: S.dashboard.scopeMine })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    fireEvent.click(screen.getByRole('button', { name: S.dashboard.scopeAll }))
    expect(await screen.findByRole('button', { name: /Sangaré/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Coulibaly/ })).toBeInTheDocument()
    // The choice is this person's, on this workstation, for the next visit to the home.
    expect(localStorage.getItem('kenelafia:home-scope:doctor-me')).toBe('all')
  })

  it('shows the desk everyone’s day, with no choice to make', async () => {
    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={() => {}}
      />,
    )
    expect(await screen.findByText(S.dashboard.noToday)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.dashboard.scopeMine })).toBeNull()
  })

  it('says a patient whose visit is open is in consultation, offers to resume, and does not count them waiting', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Diarra',
        given: ['Mariam'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const a = await createAppointment(
      db,
      repos,
      { patientId: patient.id, programId: 'vitals', scheduledStart: `${todayLocalIso()}T09:00:00` },
      ctx,
    )
    await repos.appointments.update(
      a.id,
      { status: 'checked-in', checkedInAt: `${todayLocalIso()}T08:50:00`, encounterId: 'enc-open' },
      ctx,
    )

    render(
      <TodayAppointments
        rt={makeRt()}
        practitionerNames={new Map()}
        sitePrograms={['vitals']}
        onOpenPatient={() => {}}
        onStartAppointment={() => {}}
      />,
    )

    expect((await screen.findAllByText(S.dashboard.inConsultation)).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: S.dashboard.resumeVisit })).toBeInTheDocument()
    expect(screen.getByText(S.dashboard.daySummary(1, 0))).toBeInTheDocument()
  })

  describe('in a zone far from UTC', () => {
    inTimeZone('Pacific/Kiritimati')

    it('calls a booked slot late only once its local time has passed', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      // 10:00 on the wall in Kiritimati (UTC+14) is 20:00 the day before in UTC.
      vi.setSystemTime(new Date('2026-10-14T10:00:00+14:00'))
      try {
        const patient = await repos.patients.create(
          {
            family: 'Keïta',
            given: ['Awa'],
            gender: 'female',
            birthDate: '1990-01-01',
            birthDatePrecision: 'day',
            birthDateEstimated: false,
          },
          ctx,
        )
        for (const hour of ['09', '11']) {
          await createAppointment(
            db,
            repos,
            { patientId: patient.id, programId: 'vitals', scheduledStart: `2026-10-14T${hour}:00:00` },
            ctx,
          )
        }
        render(
          <TodayAppointments
            rt={makeRt()}
            practitionerNames={new Map()}
            sitePrograms={['vitals']}
            onOpenPatient={() => {}}
          />,
        )
        expect(await screen.findAllByText(S.dashboard.bookedLate)).toHaveLength(2)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
