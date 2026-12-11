import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { generateDek, importDek } from '@/core/keyvault'
import { createAppointment, markNoShowAppointment } from '@/repo/appointments'
import { noShowCount, setOnlineBookingBlock } from './bookingBlocks'

const desk = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'u-desk',
  role: 'MedicalSecretary' as const,
}
let rt: AppRuntime
let dbName: string

beforeEach(async () => {
  dbName = `test-blocks-${crypto.randomUUID()}`
  rt = await createRuntime(dbName)
  rt.keyProvider.setDek(await importDek(generateDek()))
  rt.readGuard.set({ kind: 'session', ctx: { role: desk.role } })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('repeated no-shows', () => {
  it('counts a patient’s missed visits, and only theirs', async () => {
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
    for (const start of ['2026-09-01T09:00:00', '2026-09-08T09:00:00', '2026-09-15T09:00:00']) {
      const a = await createAppointment(
        rt.db,
        rt.repos,
        {
          patientId: patient.id,
          programId: 'general-medicine',
          scheduledStart: start,
          durationMinutes: 20,
        },
        desk,
      )
      if (start !== '2026-09-15T09:00:00') await markNoShowAppointment(rt.db, rt.repos, a.id, desk)
    }
    expect(await noShowCount(rt, patient.id)).toBe(2)
  })

  it('asks the server to bar the number, and says when it could not', async () => {
    const sent: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)))
        return new Response('{}', { status: sent.length === 1 ? 200 : 503 })
      }),
    )
    await setOnlineBookingBlock('site-1', '+223 00 00 00 01', true)
    expect(sent).toEqual([{ phone: '+223 00 00 00 01', blocked: true }])
    await expect(setOnlineBookingBlock('site-1', '+223 00 00 00 01', false)).rejects.toThrow('503')
  })
})
