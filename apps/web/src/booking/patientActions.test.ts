import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import type { PatientAction } from '@kenelafia/api-contract'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { createAppointment } from '@/repo/appointments'
import { declareUnavailability } from '@/repo/practitionerUnavailability'
import { S } from '@/i18n'
import { applyPatientActions } from './patientActions'

const SITE = 'site-1'
const DR = '00000000-0000-4000-8000-0000000000d1'
const desk = { siteId: SITE, deviceId: 'device-1', userId: 'u-desk', role: 'MedicalSecretary' as const }
const session = {
  user: { id: desk.userId, name: 'Desk', role: desk.role },
  ctx: desk,
} as unknown as Session

let rt: AppRuntime
let dbName: string
let actions: PatientAction[]
let calls: string[]
let claimStatus: number

beforeEach(async () => {
  dbName = `test-patient-actions-${crypto.randomUUID()}`
  rt = await createRuntime(dbName)
  rt.keyProvider.setDek(await importDek(generateDek()))
  rt.readGuard.set({ kind: 'session', ctx: { role: desk.role } })
  actions = []
  calls = []
  claimStatus = 200
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://server').pathname
      if (path.endsWith('/patient-actions'))
        return new Response(JSON.stringify({ actions }), { status: 200 })
      const step = path.split('/').pop() ?? ''
      calls.push(`${step}${init?.body ? ` ${String(init.body)}` : ''}`)
      return new Response('{}', { status: step === 'claim' ? claimStatus : 200 })
    }),
  )
})

afterEach(async () => {
  vi.unstubAllGlobals()
  rt.db.close()
  await Dexie.delete(dbName)
})

async function appointment(start: string) {
  const patient = await rt.repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-04-12',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    desk,
  )
  return createAppointment(
    rt.db,
    rt.repos,
    {
      patientId: patient.id,
      programId: 'general-medicine',
      practitionerId: DR,
      scheduledStart: start,
      durationMinutes: 20,
    },
    desk,
  )
}

describe('applying patients’ changes', () => {
  it('cancels the appointment a patient cancelled, and says so to the server', async () => {
    const appt = await appointment('2026-10-13T09:00:00')
    actions = [{ id: 'a1', appointmentId: appt.id, kind: 'cancel', requestedAt: '2026-10-11T10:00:00Z' }]
    const done = await applyPatientActions(rt, session, SITE)
    expect(done.applied.map((a) => a.id)).toEqual(['a1'])
    expect(await rt.repos.appointments.get(appt.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: S.booking.cancelledByPatient,
    })
    expect(calls).toEqual(['claim', 'applied'])
  })

  it('moves the appointment to the time the patient chose', async () => {
    const appt = await appointment('2026-10-13T09:00:00')
    actions = [
      {
        id: 'a2',
        appointmentId: appt.id,
        kind: 'move',
        start: '2026-10-14T10:00:00',
        end: '2026-10-14T10:20:00',
        practitionerId: DR,
        requestedAt: '2026-10-11T10:00:00Z',
      },
    ]
    await applyPatientActions(rt, session, SITE)
    expect(await rt.repos.appointments.get(appt.id)).toMatchObject({
      status: 'booked',
      scheduledStart: '2026-10-14T10:00:00',
      scheduledEnd: '2026-10-14T10:20:00',
    })
  })

  it('refuses a move onto a leave declared since, and a change to a visit already started', async () => {
    const moved = await appointment('2026-10-13T09:00:00')
    const started = await appointment('2026-10-13T11:00:00')
    await rt.repos.appointments.update(started.id, { status: 'checked-in' }, desk)
    await declareUnavailability(
      rt.db,
      rt.repos,
      { practitionerId: DR, start: '2026-10-14T08:00:00', end: '2026-10-14T12:00:00', reason: 'leave' },
      desk,
    )
    actions = [
      {
        id: 'm',
        appointmentId: moved.id,
        kind: 'move',
        start: '2026-10-14T10:00:00',
        end: '2026-10-14T10:20:00',
        practitionerId: DR,
        requestedAt: '2026-10-11T10:00:00Z',
      },
      { id: 'c', appointmentId: started.id, kind: 'cancel', requestedAt: '2026-10-11T10:00:00Z' },
    ]
    const done = await applyPatientActions(rt, session, SITE)
    expect(done.rejected.map((a) => a.id)).toEqual(['m', 'c'])
    expect(calls).toEqual([
      'claim',
      'rejected {"reason":"unavailable"}',
      'claim',
      'rejected {"reason":"not_booked"}',
    ])
    expect((await rt.repos.appointments.get(moved.id))?.scheduledStart).toBe('2026-10-13T09:00:00')
  })

  it('acknowledges a change already applied here, and leaves alone one another desk holds', async () => {
    const appt = await appointment('2026-10-13T09:00:00')
    await rt.repos.appointments.update(appt.id, { status: 'cancelled' }, desk)
    actions = [{ id: 'a3', appointmentId: appt.id, kind: 'cancel', requestedAt: '2026-10-11T10:00:00Z' }]
    expect((await applyPatientActions(rt, session, SITE)).applied).toHaveLength(1)

    claimStatus = 409
    calls = []
    expect(await applyPatientActions(rt, session, SITE)).toEqual({ applied: [], rejected: [] })
    expect(calls).toEqual(['claim'])
  })
})
