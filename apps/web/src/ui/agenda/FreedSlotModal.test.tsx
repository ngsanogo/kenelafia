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
import { nowIso } from '@/core/clock'
import { addToWaitlist, listWaitingEntries } from '@/repo/waitlist'
import { createAppointment, cancelAppointment } from '@/repo/appointments'
import { S } from '@/i18n'
import { FreedSlotModal } from './FreedSlotModal'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Appointment, Patient, User, WaitlistEntry } from '@kenelafia/domain/entities'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let patient: Patient
let cancelled: Appointment
let entry: WaitlistEntry

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

function makeRt(): AppRuntime {
  return { db, repos } as unknown as AppRuntime
}

function makeSession(): Session {
  return { ctx, user: { id: ctx.userId, role: 'ItAdmin' } } as unknown as Session
}

const PRACTITIONERS = [
  { id: 'user-1', name: 'Dr Keïta', role: 'Physician' },
] as unknown as readonly User[]

beforeEach(async () => {
  db = openDb(`test-freedslot-${dbCounter++}`)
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
  })
  patient = await repos.patients.create(
    {
      family: 'Coulibaly',
      given: ['Fanta'],
      gender: 'female',
      birthDate: '1985-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  // The freed slot: a booked appointment that was just cancelled.
  const appt = await createAppointment(
    db,
    repos,
    { patientId: patient.id, programId: 'general-medicine', scheduledStart: '2026-09-10T10:30:00' },
    ctx,
  )
  cancelled = await cancelAppointment(db, repos, appt.id, ctx)
  entry = await addToWaitlist(db, repos, { patientId: patient.id, programId: 'general-medicine' }, ctx)
})

afterEach(async () => {
  cleanup()
  db.close()
  await db.delete()
})

function renderModal(onBooked = () => {}, onClose = () => {}) {
  return render(
    <FreedSlotModal
      rt={makeRt()}
      session={makeSession()}
      cancelled={cancelled}
      candidates={[entry]}
      patients={new Map([[patient.id, patient]])}
      practitioners={PRACTITIONERS}
      onClose={onClose}
      onBooked={onBooked}
    />,
  )
}

describe('FreedSlotModal', () => {
  it('proposes the waiting candidates for the freed slot, and dismissing books nobody', async () => {
    const onClose = vi.fn()
    renderModal(() => {}, onClose)
    expect(await screen.findByText('Créneau libéré')).toBeInTheDocument()
    // Whoever is offered the slot is called: the number, or that there is none.
    expect(screen.getByRole('button', { name: /Coulibaly Fanta/ })).toHaveTextContent(S.patient.noPhone)

    fireEvent.click(screen.getByRole('button', { name: 'Ne proposer à personne' }))
    expect(onClose).toHaveBeenCalled()
    // Nothing was booked, the entry still waits.
    expect(await db.appointments.count()).toBe(1) // only the cancelled one
    expect(await listWaitingEntries(db, repos)).toHaveLength(1)
  })

  it('picking a candidate books the freed slot itself and marks the entry booked', async () => {
    const onBooked = vi.fn()
    renderModal(onBooked)
    fireEvent.click(await screen.findByRole('button', { name: /Coulibaly/ }))

    // The shared booking form opens PRE-FILLED with the freed slot's date and time.
    expect(await screen.findByRole('button', { name: S.appointment.book })).toBeInTheDocument()
    expect(screen.getByLabelText(/^Date/)).toHaveValue('2026-09-10')
    expect(screen.getByLabelText(/^Heure/)).toHaveValue('10:30')
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))

    await waitFor(() => expect(onBooked).toHaveBeenCalled())
    const appointments = await db.appointments.toArray()
    const replacement = appointments.find((a) => a.status === 'booked')
    expect(replacement?.scheduledStart).toBe('2026-09-10T10:30:00')
    expect(replacement?.patientId).toBe(patient.id)
    // The queue exit carries its trace.
    expect(await listWaitingEntries(db, repos)).toHaveLength(0)
    const hydrated = await repos.waitlistEntries.get(entry.id)
    expect(hydrated?.status).toBe('booked')
    expect(hydrated?.bookedAppointmentId).toBe(replacement?.id)
  })
})
