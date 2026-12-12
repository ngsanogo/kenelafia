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
import { nowIso, todayLocalIso } from '@/core/clock'
import { addToWaitlist, listWaitingEntries } from '@/repo/waitlist'
import { createMotive } from '@/repo/visitMotives'
import { S } from '@/i18n'
import { WaitlistPanel, bookWaitlistEntry } from './WaitlistPanel'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient, User } from '@kenelafia/domain/entities'
import { foundPatients } from '@/test/foundPatients'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let patient: Patient

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

/** The add-entry modal searches patients through `rt.patientIndex` — stubbed to the seeded one. */
function makeRt(): AppRuntime {
  return {
    db,
    repos,
    patientIndex: { search: () => foundPatients(patient) },
  } as unknown as AppRuntime
}

function makeSession(): Session {
  return { ctx, user: { id: ctx.userId, role: 'ItAdmin' } } as unknown as Session
}

const PRACTITIONERS = [
  { id: 'user-1', name: 'Dr Keïta', role: 'Physician' },
  { id: 'user-2', name: 'Awa Sangaré', role: 'Midwife' },
] as unknown as readonly User[]

beforeEach(async () => {
  db = openDb(`test-waitlistpanel-${dbCounter++}`)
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
    enabledPrograms: ['general-medicine'],
  })
  patient = await repos.patients.create(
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
})

afterEach(async () => {
  cleanup()
  db.close()
  await db.delete()
})

function renderPanel(onChanged = () => {}) {
  return render(
    <WaitlistPanel
      rt={makeRt()}
      session={makeSession()}
      practitioners={PRACTITIONERS}
      onChanged={onChanged}
    />,
  )
}

describe('WaitlistPanel', () => {
  it('shows the empty state when nobody waits', async () => {
    renderPanel()
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
    expect(await screen.findByText("Personne en liste d'attente.")).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: S.common.loading })).not.toBeInTheDocument()
  })

  it('registers a patient through the add modal — proof at the Dexie source', async () => {
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Ajouter' }))
    fireEvent.change(screen.getByRole('searchbox', { name: S.agenda.searchPatient }), {
      target: { value: 'Tra' },
    })
    fireEvent.click(await screen.findByRole('button', { name: /Traoré/ }))
    fireEvent.change(await screen.findByLabelText('Note (optionnelle, chiffrée)'), {
      target: { value: 'souhaite un créneau plus tôt' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter' }))

    await waitFor(async () => {
      expect(await listWaitingEntries(db, repos)).toHaveLength(1)
    })
    const [entry] = await listWaitingEntries(db, repos)
    expect(entry.patientId).toBe(patient.id)
    expect(entry.programId).toBe('general-medicine')
    expect(entry.note).toBe('souhaite un créneau plus tôt')
    // The list refreshed with the new entry.
    expect(await screen.findByText(/Traoré/)).toBeInTheDocument()
    expect(screen.getByText('1 patient en attente de créneau')).toBeInTheDocument()
  })

  it('removes an entry behind a two-step confirm', async () => {
    await addToWaitlist(db, repos, { patientId: patient.id, programId: 'general-medicine' }, ctx)
    renderPanel()
    expect(await screen.findByText(/Traoré/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retirer' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmer ?' }))

    await waitFor(async () => {
      expect(await listWaitingEntries(db, repos)).toHaveLength(0)
    })
    expect(await screen.findByText("Personne en liste d'attente.")).toBeInTheDocument()
  })

  it('prefills the visit type stored on the waiting entry', async () => {
    await addToWaitlist(
      db,
      repos,
      {
        patientId: patient.id,
        programId: 'general-medicine',
        appointmentType: 'follow-up',
      },
      ctx,
    )
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Planifier' }))
    expect(await screen.findByLabelText(S.appointment.motive)).toHaveValue('follow-up')
  })

  it('books an entry through the shared booking form and marks it booked with the appointment id', async () => {
    await addToWaitlist(
      db,
      repos,
      { patientId: patient.id, programId: 'general-medicine', practitionerId: 'user-2' },
      ctx,
    )
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Planifier' }))

    // The shared booking form opens, pre-set on the entry's preferred practitioner.
    expect(await screen.findByRole('button', { name: S.appointment.book })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: /Praticien/ })).toHaveValue('user-2')
    fireEvent.click(screen.getByRole('button', { name: S.appointment.book }))

    // The booking writes the appointment, then marks the entry booked: the test waits for the
    // second write, not just the first — under a loaded machine the two land apart.
    await waitFor(async () => {
      expect(await listWaitingEntries(db, repos)).toHaveLength(0)
    })
    const appt = await db.appointments.toCollection().first()
    expect(appt?.patientId).toBe(patient.id)
    expect(appt?.scheduledStart.startsWith(todayLocalIso())).toBe(true)
    // The entry left the queue as BOOKED, tracing the appointment that satisfied it.
    const rows = await db.waitlistEntries.toArray()
    const hydrated = await repos.waitlistEntries.get(rows[0].id)
    expect(hydrated?.status).toBe('booked')
    expect(hydrated?.bookedAppointmentId).toBe(appt?.id)
  })

  it('booking again after a cut between the appointment and the mark finds the same appointment', async () => {
    const entry = await addToWaitlist(
      db,
      repos,
      { patientId: patient.id, programId: 'general-medicine' },
      ctx,
    )
    const draft = {
      date: todayLocalIso(),
      time: '10:00',
      durationMinutes: 30,
      appointmentType: '',
      programId: 'general-medicine',
      motiveId: undefined,
      reason: undefined,
      practitionerId: 'user-1',
      resourceId: undefined,
    }
    const cut = vi.spyOn(repos.waitlistEntries, 'update').mockRejectedValueOnce(new Error('power cut'))
    await expect(bookWaitlistEntry(makeRt(), makeSession(), entry, draft)).rejects.toThrow('power cut')
    cut.mockRestore()

    expect(await listWaitingEntries(db, repos)).toHaveLength(1)
    expect(await db.appointments.count()).toBe(1)

    await bookWaitlistEntry(makeRt(), makeSession(), entry, draft)
    expect(await listWaitingEntries(db, repos)).toHaveLength(0)
    expect(await db.appointments.count()).toBe(1)
    const [row] = await db.waitlistEntries.toArray()
    const hydrated = await repos.waitlistEntries.get(row.id)
    expect(hydrated?.status).toBe('booked')
    expect(hydrated?.bookedAppointmentId).toBe((await db.appointments.toCollection().first())?.id)
  })
})

describe('WaitlistPanel — a facility with motives', () => {
  it('registers what the patient waits for as a motive, which decides the programme', async () => {
    const tension = await createMotive(
      repos,
      { label: 'Prise de tension', durationMinutes: 10, audience: 'staff', programId: 'vitals' },
      ctx,
    )
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Ajouter' }))
    fireEvent.change(screen.getByRole('searchbox', { name: S.agenda.searchPatient }), {
      target: { value: 'Tra' },
    })
    fireEvent.click(await screen.findByRole('button', { name: /Traoré/ }))
    const motive = await screen.findByRole('combobox', { name: new RegExp(S.appointment.motive) })
    expect(motive).toHaveValue(tension.id)
    expect(screen.queryByRole('combobox', { name: new RegExp(S.agenda.bookPickProgram) })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter' }))

    await waitFor(async () => expect(await listWaitingEntries(db, repos)).toHaveLength(1))
    const [entry] = await listWaitingEntries(db, repos)
    expect(entry).toMatchObject({ motiveId: tension.id, programId: 'vitals' })
  })
})
