import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { createAppointment } from './appointments'
import { declareUnavailability } from './practitionerUnavailability'
import { startEncounter } from './clinical'
import {
  appointmentToActivitySlice,
  encounterToActivitySlice,
  loadActivityReportSources,
  unavailabilityToActivitySlice,
} from './activity'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

beforeEach(async () => {
  dbName = `test-activity-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Traore',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('loadActivityReportSources (RAP-01)', () => {
  it('returns encounters, appointments and overlapping unavailabilities for the period', async () => {
    const enc = await startEncounter(
      db,
      repos,
      {
        patientId,
        typeCode: 'CONSULT',
        typeLabel: 'Consultation',
        at: '2026-10-05',
      },
      ctx,
    )
    await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-10-05T09:00:00',
        appointmentType: 'consultation',
        practitionerId: ctx.userId,
      },
      ctx,
    )
    // Outside the period — must not appear.
    await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'general-medicine',
        scheduledStart: '2026-09-01T09:00:00',
        appointmentType: 'follow-up',
      },
      ctx,
    )
    await declareUnavailability(
      db,
      repos,
      {
        practitionerId: ctx.userId,
        start: '2026-10-10T00:00:00',
        end: '2026-10-12T00:00:00',
        reason: 'leave',
      },
      ctx,
    )

    const sources = await loadActivityReportSources(db, repos, '2026-10-01', '2026-10-31')
    expect(sources.encounters.map((e) => e.id)).toContain(enc.id)
    expect(sources.appointments).toHaveLength(1)
    expect(sources.appointments[0]?.scheduledStart.startsWith('2026-10-05')).toBe(true)
    expect(sources.unavailabilities).toHaveLength(1)

    const found = sources.encounters.find((e) => e.id === enc.id)
    expect(found).toBeDefined()
    if (!found) return
    const encSlice = encounterToActivitySlice(found)
    expect(encSlice.typeKey).toMatch(/Consultation|CONSULT/)
    const appt = sources.appointments[0]
    const leave = sources.unavailabilities[0]
    expect(appt).toBeDefined()
    expect(leave).toBeDefined()
    if (!appt || !leave) return
    expect(appointmentToActivitySlice(appt).appointmentType).toBe('consultation')
    expect(unavailabilityToActivitySlice(leave).reason).toBe('leave')
  })
})
