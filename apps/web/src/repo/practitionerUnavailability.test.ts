import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { createAppointment, createRecurringAppointments } from './appointments'
import {
  PractitionerUnavailableError,
  cancelUnavailability,
  declareUnavailability,
} from './practitionerUnavailability'

/**
 * Pins that booking onto a declared unavailability is refused end-to-end through the repository,
 * under a real DEK. The booking refusal is the one hard block on the agenda (slot and room clashes
 * only warn); these tests also pin that the block reads only cleartext clearKeys, no decryption.
 */

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string
const DR = 'user-1'
const OTHER_DR = 'user-2'
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: DR,
  role: 'ItAdmin',
}

async function seed() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Diallo',
      given: ['Mamadou'],
      gender: 'male',
      birthDate: '2020-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
}

beforeEach(async () => {
  dbName = `test-unavail-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

/** A morning leave window for DR: 09:00–12:00 on 2026-07-16. */
async function declareMorningLeave() {
  return declareUnavailability(
    db,
    repos,
    { practitionerId: DR, start: '2026-07-16T09:00:00', end: '2026-07-16T12:00:00', reason: 'leave' },
    ctx,
  )
}

function book(scheduledStart: string, over: Partial<Parameters<typeof createAppointment>[2]> = {}) {
  return createAppointment(
    db,
    repos,
    { patientId, programId: 'vitals', scheduledStart, practitionerId: DR, ...over },
    ctx,
  )
}

describe('booking onto a declared unavailability is refused (#211)', () => {
  it('refuses a slot inside the window and writes NO appointment', async () => {
    await declareMorningLeave()
    await expect(book('2026-07-16T10:00:00')).rejects.toBeInstanceOf(PractitionerUnavailableError)
    expect(await db.appointments.count()).toBe(0)
  })

  it('names the overlapping window on the error (so the UI can say why)', async () => {
    const leave = await declareMorningLeave()
    const err = await book('2026-07-16T10:00:00').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(PractitionerUnavailableError)
    const conflicts = (err as PractitionerUnavailableError).conflicts
    expect(conflicts.map((w) => w.id)).toEqual([leave.id])
    expect(conflicts[0].reason).toBe('leave')
  })

  it('allows a back-to-back slot that ends exactly when the window starts (half-open)', async () => {
    await declareUnavailability(
      db,
      repos,
      { practitionerId: DR, start: '2026-07-16T10:30:00', end: '2026-07-16T12:00:00' },
      ctx,
    )
    const a = await book('2026-07-16T10:00:00', { durationMinutes: 30 }) // 10:00–10:30, touches 10:30
    expect(a.status).toBe('booked')
  })

  it('does not block another practitioner during the window', async () => {
    await declareMorningLeave() // DR on leave
    const a = await book('2026-07-16T10:00:00', { practitionerId: OTHER_DR })
    expect(a.practitionerId).toBe(OTHER_DR)
    expect(await db.appointments.count()).toBe(1)
  })

  it('refuses a whole recurring series when ONE occurrence lands in a window (nothing written)', async () => {
    // Weekly ×3 from 07-16 → 07-16, 07-23, 07-30. Put the leave on the second occurrence.
    await declareUnavailability(
      db,
      repos,
      {
        practitionerId: DR,
        start: '2026-07-23T09:00:00',
        end: '2026-07-23T12:00:00',
        reason: 'training',
      },
      ctx,
    )
    await expect(
      createRecurringAppointments(
        db,
        repos,
        { patientId, programId: 'vitals', scheduledStart: '2026-07-16T10:00:00', practitionerId: DR },
        { frequency: 'weekly', interval: 1, count: 3 },
        ctx,
      ),
    ).rejects.toBeInstanceOf(PractitionerUnavailableError)
    // Fail-closed: the two free occurrences must not have been booked either.
    expect(await db.appointments.count()).toBe(0)
  })

  it('books the slot again once the window is cancelled', async () => {
    const leave = await declareMorningLeave()
    await expect(book('2026-07-16T10:00:00')).rejects.toBeInstanceOf(PractitionerUnavailableError)
    await cancelUnavailability(db, repos, leave.id, ctx)
    const a = await book('2026-07-16T10:00:00')
    expect(a.status).toBe('booked')
  })

  it('seals the note but keeps the overlap axes in clear (the block needs no key)', async () => {
    const w = await declareUnavailability(
      db,
      repos,
      {
        practitionerId: DR,
        start: '2026-07-16T09:00:00',
        end: '2026-07-16T12:00:00',
        reason: 'other',
        note: 'Personal matter',
      },
      ctx,
    )
    const raw = await db.practitionerUnavailabilities.get(w.id)
    // clearKeys stay readable with no DEK — this is what lets the refusal fire on a keyless station.
    expect(raw?.practitionerId).toBe(DR)
    expect(raw?.start).toBe('2026-07-16T09:00:00')
    expect(raw?.end).toBe('2026-07-16T12:00:00')
    expect(raw?.reason).toBe('other')
    // The free-text note is sealed: present only inside the envelope, never in clear on the row.
    expect((raw as { enc?: unknown }).enc).toBeDefined()
    expect(raw?.note).toBeUndefined()
  })
})
