// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON } from '@kenelafia/domain/identity'
import { nowIso, todayLocalIso } from '@/core/clock'
import { createAppointment, checkInAppointment } from '@/repo/appointments'
import { S } from '@/i18n'
import { createMotive } from '@/repo/visitMotives'
import { WaitingRoomPanel } from './WaitingRoomPanel'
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
  db = openDb(`test-waitingroom-${dbCounter++}`)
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

async function seedPatient(family: string) {
  return repos.patients.create(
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
}

describe('WaitingRoomPanel', () => {
  it('shows the empty state when nobody is checked in', async () => {
    render(
      <WaitingRoomPanel
        rt={makeRt()}
        practitionerNames={new Map()}
        currentUserId={ctx.userId}
        onOpenPatient={() => {}}
        onStart={() => {}}
      />,
    )
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
    expect(await screen.findByText("Aucun patient en salle d'attente.")).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: S.common.loading })).not.toBeInTheDocument()
  })

  it('lists a checked-in patient with arrival, wait badge and program, and starts the visit', async () => {
    const p = await seedPatient('Traoré')
    const a = await createAppointment(
      db,
      repos,
      { patientId: p.id, programId: 'vitals', scheduledStart: `${todayLocalIso()}T08:00:00` },
      ctx,
    )
    await checkInAppointment(db, repos, a.id, ctx)

    const onStart = vi.fn()
    render(
      <WaitingRoomPanel
        rt={makeRt()}
        practitionerNames={new Map([[ctx.userId, 'Dr Keïta']])}
        currentUserId={ctx.userId}
        onOpenPatient={() => {}}
        onStart={onStart}
      />,
    )

    expect(await screen.findByText(/Traoré/)).toBeInTheDocument()
    expect(screen.getByText('1 patient en attente')).toBeInTheDocument()
    expect(screen.getByText(/\d+ min d'attente/)).toBeInTheDocument()
    // The reason line is written twice (under the name on a phone, in its column from md up).
    expect(screen.getAllByText(/Dr Keïta/).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Démarrer la consultation' }))
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onStart.mock.calls[0][0].id).toBe(a.id)
    expect(onStart.mock.calls[0][2]).toBe('vitals')
  })

  it('offers no Start button to a role that cannot start a consultation', async () => {
    const p = await seedPatient('Diarra')
    const a = await createAppointment(
      db,
      repos,
      { patientId: p.id, programId: 'vitals', scheduledStart: `${todayLocalIso()}T08:15:00` },
      ctx,
    )
    await checkInAppointment(db, repos, a.id, ctx)

    render(
      <WaitingRoomPanel
        rt={makeRt()}
        practitionerNames={new Map()}
        currentUserId={ctx.userId}
        onOpenPatient={() => {}}
      />,
    )

    expect(await screen.findByText(/Diarra/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Démarrer la consultation' })).toBeNull()
  })

  it('refuses to start a visit whose program is disabled on this workstation', async () => {
    const p = await seedPatient('Coulibaly')
    // `cpn` is NOT in the site's enabledPrograms — the row shows, the start button does not arm.
    const a = await createAppointment(
      db,
      repos,
      { patientId: p.id, programId: 'cpn', scheduledStart: `${todayLocalIso()}T08:30:00` },
      ctx,
    )
    await checkInAppointment(db, repos, a.id, ctx)

    render(
      <WaitingRoomPanel
        rt={makeRt()}
        practitionerNames={new Map()}
        currentUserId={ctx.userId}
        onOpenPatient={() => {}}
        onStart={() => {}}
      />,
    )
    expect(await screen.findByText(/Coulibaly/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Démarrer la consultation' })).toBeDisabled()
  })
})

describe('WaitingRoomPanel — one column per question, the clinician’s own patients to start', () => {
  it('says since when, for how long, who, for what and with whom', async () => {
    const motive = await createMotive(
      repos,
      { label: 'Prise de tension', durationMinutes: 10, audience: 'staff', programId: 'vitals' },
      ctx,
    )
    const p = await seedPatient('Traoré')
    const a = await createAppointment(
      db,
      repos,
      {
        patientId: p.id,
        programId: 'vitals',
        motiveId: motive.id,
        practitionerId: 'user-2',
        scheduledStart: `${todayLocalIso()}T08:00:00`,
      },
      ctx,
    )
    await checkInAppointment(db, repos, a.id, ctx)
    render(
      <WaitingRoomPanel
        rt={makeRt()}
        practitionerNames={new Map([['user-2', 'Fatoumata Sidibé']])}
        currentUserId={ctx.userId}
        onOpenPatient={() => {}}
        onStart={() => {}}
      />,
    )
    const row = (await screen.findByRole('button', { name: /Traoré/ })).closest('tr') as HTMLElement
    const cells = within(row).getAllByRole('cell')
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      S.waitingRoom.colArrived,
      S.waitingRoom.colWait,
      S.agenda.colPatient,
      S.agenda.colReason,
      S.agenda.colPractitioner,
      S.appointment.startVisit,
    ])
    expect(cells[3]).toHaveTextContent(/^Prise de tension$/)
    expect(cells[4]).toHaveTextContent(/^Fatoumata Sidibé$/)
    // A colleague's patient waits for the colleague: no start offered here.
    expect(within(row).queryByRole('button', { name: S.appointment.startVisit })).toBeNull()
  })
})
