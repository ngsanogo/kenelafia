/**
 * A leave the physician declared closes the attach of an online booking, as it closes the
 * agenda: the attach is refused before any chart is written. The public page's own free times are
 * the server's (`apps/sync-api/src/booking/booking.test.ts`, "offers no time during a declared
 * leave").
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import type { StaffBooking } from '@kenelafia/api-contract'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { addCalendarDays, nowIso, todayLocalIso } from '@/core/clock'
import { generateDek, importDek } from '@/core/keyvault'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { PractitionerUnavailableError, declareUnavailability } from '@/repo/practitionerUnavailability'
import { makeRepositories } from '@/repo/repositories'
import { PatientIndex } from '@/repo/patientIndex'
import type { WriteContext } from '@/repo/repository'
import { materializeBooking } from './materialize'

const DR = 'user-dr'
const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: DR, role: 'Physician' }
const session = { ctx } as Session
const site = { key: SINGLETON.site, siteId: ctx.siteId, name: 'Cabinet' } as SiteSingleton

let counter = 0
let db: KenelafiaDB
let rt: AppRuntime
/** Tomorrow: every time of it lies ahead. */
let day: string

function bookingAt(start: string, end: string): StaffBooking {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    practitionerId: DR,
    start,
    end,
    confirmationCode: 'ABCD2345',
    returning: false,
    smsReminders: false,
    identity: { family: 'Traoré', given: 'Awa', phone: '+00 20 21 00 01' },
  }
}

beforeEach(async () => {
  db = openDb(`test-declared-leave-${counter++}`)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  const repos = makeRepositories(db, keys)
  rt = { db, repos, patientIndex: new PatientIndex() } as unknown as AppRuntime
  await db.singletons.put({ ...site, codePrefix: 'CAB', createdAt: nowIso(), enrolledBy: DR })
  await repos.users.create({ id: DR, name: 'Dr Awa', username: 'awa', role: 'Physician' }, ctx)
  day = addCalendarDays(todayLocalIso(), 1)
  await declareUnavailability(
    db,
    repos,
    { practitionerId: DR, start: `${day}T08:00:00`, end: `${day}T12:00:00`, reason: 'leave' },
    ctx,
  )
})

afterEach(async () => {
  db.close()
  await Dexie.delete(db.name)
})

describe('a declared leave on the attach of an online booking', () => {
  it('refuses an attach inside it before any chart is written', async () => {
    const attaching = materializeBooking(
      rt,
      session,
      bookingAt(`${day}T09:00:00`, `${day}T09:30:00`),
      { kind: 'new', birthDate: '1990-04-12', gender: 'female' },
      [],
    )

    await expect(attaching).rejects.toBeInstanceOf(PractitionerUnavailableError)
    expect(await db.patients.count()).toBe(0)
    expect(await db.appointments.count()).toBe(0)
  })

  it('attaches a booking outside it, chart and appointment', async () => {
    await materializeBooking(
      rt,
      session,
      bookingAt(`${day}T14:00:00`, `${day}T14:30:00`),
      { kind: 'new', birthDate: '1990-04-12', gender: 'female' },
      [],
    )

    expect(await db.patients.count()).toBe(1)
    expect(await db.appointments.count()).toBe(1)
  })
})
