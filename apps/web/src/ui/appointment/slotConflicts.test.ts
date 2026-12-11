import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { createAppointment } from '@/repo/appointments'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { getProgram } from '@/clinical/catalog'
import type { AppRuntime } from '@/app/runtime'
import { S } from '@/i18n'
import { slotConflictViews } from './slotConflicts'

/**
 * The double-booking warning must name the other patient on a sealed database. A cleartext
 * fixture would hide the defect: raw `db.patients.get` returns a row without family/given,
 * `formatPatientName` returns '', and the UI shows a blank name.
 */

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string

const PRACTITIONER = 'user-1'
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: PRACTITIONER,
  role: 'ItAdmin',
}

const PATIENT = {
  family: 'Diallo',
  given: ['Fatoumata'],
  gender: 'female' as const,
  birthDate: '1990-01-01',
  birthDatePrecision: 'day' as const,
  birthDateEstimated: false,
}

beforeEach(async () => {
  dbName = `test-slot-conflicts-ui-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(PATIENT, ctx)
  patientId = p.id
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

function runtime(): AppRuntime {
  return { db, repos } as unknown as AppRuntime
}

describe('slotConflictViews — sealed patient name (#340)', () => {
  it('shows the hydrated patient name, never a blank label', async () => {
    await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T09:00:00',
        durationMinutes: 30,
      },
      ctx,
    )

    // Premises of the bug: the RAW row is sealed (family/given absent), so formatting it
    // yields ''. If this premise fails, the rest of the test is a false green.
    const raw = await db.patients.get(patientId)
    expect(raw?.enc).toBeDefined()
    expect(raw?.family).toBeUndefined()
    expect(raw?.given).toBeUndefined()
    // Same call the buggy path made on the raw row — family/given are absent, so the name is ''.
    expect(formatPatientName(raw as unknown as Parameters<typeof formatPatientName>[0])).toBe('')

    const views = await slotConflictViews(runtime(), '2026-07-10', '09:15', PRACTITIONER, 30, undefined)
    expect(views).toHaveLength(1)
    const expectedName = formatPatientName(PATIENT)
    expect(expectedName.length).toBeGreaterThan(0)
    expect(views[0].label).toContain(expectedName)
    expect(views[0].label.trim()).not.toBe('')
    expect(views[0].label).not.toMatch(/^\s*—/)
    expect(views[0].label).toContain(getProgram('vitals')!.frLabel)
    expect(views[0].time).toBe('09:00')
  })

  it('prefixes a room-only clash and still names the sealed patient', async () => {
    const ROOM = 'room-a'
    // Different practitioner, same room — practitioner axis is clear, resource axis fires.
    await createAppointment(
      db,
      repos,
      {
        patientId,
        programId: 'vitals',
        scheduledStart: '2026-07-10T09:00:00',
        durationMinutes: 30,
        resourceId: ROOM,
        practitionerId: 'user-other',
      },
      ctx,
    )

    const views = await slotConflictViews(runtime(), '2026-07-10', '09:15', PRACTITIONER, 30, ROOM)
    expect(views).toHaveLength(1)
    expect(views[0].label).toContain(S.appointment.roomBusy)
    expect(views[0].label).toContain(formatPatientName(PATIENT))
  })
})
