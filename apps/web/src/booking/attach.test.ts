import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import type { StaffBooking } from '@kenelafia/api-contract'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { createMotive } from '@/repo/visitMotives'
import { listPatientConsents } from '@/repo/consent'
import { attachPending, AttachError, listPendingBookings, PendingBookingsRefusedError } from './attach'
import { bookingAppointmentId } from './materialize'
import { clearSyncToken, saveSyncToken } from '@/sync/config'

const SITE = 'site-1'
const DR = '00000000-0000-4000-8000-0000000000d1'
const desk = { siteId: SITE, deviceId: 'device-1', userId: 'u-desk', role: 'MedicalSecretary' as const }
const session = {
  user: { id: desk.userId, name: 'Desk', role: desk.role },
  ctx: desk,
} as unknown as Session

let rt: AppRuntime
let dbName: string
let calls: string[]
let answers: Record<string, number>
let bookings: StaffBooking[]

function booking(fields: Partial<StaffBooking> = {}): StaffBooking {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    practitionerId: DR,
    start: '2026-10-13T09:00:00',
    end: '2026-10-13T09:20:00',
    confirmationCode: 'ABCD2345',
    returning: false,
    smsReminders: true,
    identity: { family: 'Traoré', given: 'Awa', phone: '+223 00 00 00 01', reason: 'Toux' },
    ...fields,
  }
}

function fakeServer(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://server').pathname
      const action = path.split('/').pop() ?? ''
      calls.push(`${init?.method ?? 'GET'} ${action}`)
      if (path.endsWith('/online-bookings')) {
        return new Response(JSON.stringify({ bookings }), { status: 200 })
      }
      return new Response('{}', { status: answers[action] ?? 200 })
    }),
  )
}

beforeEach(async () => {
  dbName = `test-attach-${crypto.randomUUID()}`
  rt = await createRuntime(dbName)
  rt.keyProvider.setDek(await importDek(generateDek()))
  rt.readGuard.set({ kind: 'session', ctx: { role: desk.role } })
  calls = []
  answers = {}
  bookings = []
  fakeServer()
  saveSyncToken('device-token', SITE)
})

afterEach(async () => {
  clearSyncToken(SITE)
  vi.unstubAllGlobals()
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('attaching an online booking', () => {
  it('makes the new chart findable by search at once, without signing in again', async () => {
    rt.patientIndex.replaceAll([])
    await attachPending(
      rt,
      session,
      SITE,
      booking(),
      { kind: 'new', birthDate: '1990-04-12', gender: 'female' },
      [],
    )
    expect(rt.patientIndex.search('Traoré').patients.map((p) => [p.family, p.given])).toEqual([
      ['Traoré', ['Awa']],
    ])
  })

  it('creates the chart with what the desk completed, and an appointment for the motive booked online', async () => {
    const motive = await createMotive(
      rt.repos,
      { label: 'Consultation', durationMinutes: 20, audience: 'public' },
      desk,
    )
    const row = booking({ motiveId: motive.id })
    await attachPending(
      rt,
      session,
      SITE,
      row,
      { kind: 'new', birthDate: '1990-04-12', gender: 'female' },
      [motive],
    )

    const appointment = await rt.repos.appointments.get(await bookingAppointmentId(row.id))
    expect(appointment).toMatchObject({
      practitionerId: DR,
      scheduledStart: row.start,
      scheduledEnd: row.end,
      motiveId: motive.id,
      origin: 'online',
      reason: 'Toux',
      notes: 'online:ABCD2345',
    })
    const patient = await rt.repos.patients.get(appointment?.patientId ?? '')
    expect(patient).toMatchObject({
      family: 'Traoré',
      given: ['Awa'],
      birthDate: '1990-04-12',
      gender: 'female',
    })
    const consents = await listPatientConsents(rt.db, rt.repos, patient?.id ?? '')
    expect(consents.map((c) => [c.purpose, c.decision])).toEqual([['sms-reminders', 'permit']])
    expect(calls).toEqual(['POST claim', 'POST import'])
  })

  it('attaches to the chart the desk picked, without creating one', async () => {
    const chart = await rt.repos.patients.create(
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
    const row = booking()
    await attachPending(rt, session, SITE, row, { kind: 'existing', patientId: chart.id }, [])
    const appointment = await rt.repos.appointments.get(await bookingAppointmentId(row.id))
    expect(appointment?.patientId).toBe(chart.id)
    expect(await rt.db.patients.count()).toBe(1)
  })

  it('says another desk took the booking, and writes nothing', async () => {
    answers.claim = 409
    await expect(
      attachPending(
        rt,
        session,
        SITE,
        booking(),
        { kind: 'new', birthDate: '1990-04-12', gender: 'female' },
        [],
      ),
    ).rejects.toEqual(new AttachError('taken'))
    expect(await rt.db.patients.count()).toBe(0)
  })

  it('acknowledges a booking already attached here, after a crash, instead of listing it again', async () => {
    const row = booking()
    bookings = [
      row,
      booking({ id: '22222222-2222-4222-8222-222222222222', start: '2026-10-13T08:00:00' }),
    ]
    answers.import = 503
    await attachPending(
      rt,
      session,
      SITE,
      row,
      { kind: 'new', birthDate: '1990-04-12', gender: 'female' },
      [],
    )

    answers.import = 200
    calls = []
    const listed = await listPendingBookings(rt, SITE)
    expect(listed.map((b) => b.id)).toEqual(['22222222-2222-4222-8222-222222222222'])
    expect(calls).toEqual(['GET online-bookings', 'POST import'])

    await attachPending(
      rt,
      session,
      SITE,
      row,
      { kind: 'new', birthDate: '1990-04-12', gender: 'female' },
      [],
    )
    expect(await rt.db.patients.count()).toBe(1)
    expect(await rt.db.appointments.count()).toBe(1)
  })

  it('lists nothing while the server cannot be reached: the bookings wait there', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    )
    expect(await listPendingBookings(rt, SITE)).toEqual([])
  })

  it('says the list is missing when the server refuses it, rather than listing nothing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 401 })),
    )
    await expect(listPendingBookings(rt, SITE)).rejects.toBeInstanceOf(PendingBookingsRefusedError)
  })

  it('asks nothing of a server when this workstation is enrolled on none', async () => {
    clearSyncToken(SITE)
    calls = []

    expect(await listPendingBookings(rt, SITE)).toEqual([])
    expect(calls).toEqual([])
  })
})
