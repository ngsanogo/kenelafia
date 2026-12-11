import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { ForbiddenError } from '@kenelafia/api-contract'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { WaitlistEntry } from '@kenelafia/domain/entities'
import {
  addToWaitlist,
  listWaitingEntries,
  markWaitlistBooked,
  matchesFreedSlot,
  removeFromWaitlist,
  waitlistCandidatesForSlot,
} from './waitlist'

/**
 * End-to-end through the repository under a real DEK: FIFO order, queue exits (booked / removed),
 * freed-slot matching, and the sealing boundary (only `patientId` and `status` may appear on the
 * raw Dexie row).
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

beforeEach(async () => {
  dbName = `test-waitlist-${dbCounter++}`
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
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

/** Sequential creates with a real clock gap, so FIFO assertions never tie on `createdAt`. */
async function addSpaced(
  inputs: readonly Partial<Parameters<typeof addToWaitlist>[2]>[],
): Promise<WaitlistEntry[]> {
  const created: WaitlistEntry[] = []
  for (const input of inputs) {
    created.push(
      await addToWaitlist(db, repos, { patientId, programId: 'general-medicine', ...input }, ctx),
    )
    await new Promise((r) => setTimeout(r, 3))
  }
  return created
}

describe('waitlist queue', () => {
  it('lists waiting entries FIFO — the patient who asked first is served first', async () => {
    const [first, second, third] = await addSpaced([{}, {}, {}])
    const list = await listWaitingEntries(db, repos)
    expect(list.map((e) => e.id)).toEqual([first.id, second.id, third.id])
    expect(list.every((e) => e.status === 'waiting')).toBe(true)
  })

  it('booking an entry records its appointment and removes it from the queue — without deleting it', async () => {
    const [entry] = await addSpaced([{ practitionerId: DR, note: 'après sa reprise' }])
    await markWaitlistBooked(db, repos, entry.id, 'appt-42', ctx)

    expect(await listWaitingEntries(db, repos)).toEqual([])
    const kept = await repos.waitlistEntries.get(entry.id)
    expect(kept?.status).toBe('booked')
    expect(kept?.bookedAppointmentId).toBe('appt-42')
    expect(kept?.del).toBe(0) // the trace survives: who waited, served by which appointment
  })

  it('removing an entry soft-deletes it out of the queue', async () => {
    const [entry] = await addSpaced([{}])
    await removeFromWaitlist(db, repos, entry.id, ctx)
    expect(await listWaitingEntries(db, repos)).toEqual([])
    const raw = await db.waitlistEntries.get(entry.id)
    expect(raw?.del).toBe(1)
  })

  it('a role without scheduling rights is refused (RBAC guard)', async () => {
    const noSchedulingCtx: WriteContext = {
      ...ctx,
      role: 'lecteur' as unknown as WriteContext['role'],
    }
    await expect(
      addToWaitlist(db, repos, { patientId, programId: 'general-medicine' }, noSchedulingCtx),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })
})

describe('freed-slot matching (reschedule on cancellation)', () => {
  it('an entry with no preference takes any slot; a preference binds to its practitioner', async () => {
    const [any, forDr] = await addSpaced([{}, { practitionerId: DR }])
    expect(matchesFreedSlot(any, { practitionerId: OTHER_DR, dayIso: '2026-08-10' })).toBe(true)
    expect(matchesFreedSlot(forDr, { practitionerId: DR, dayIso: '2026-08-10' })).toBe(true)
    expect(matchesFreedSlot(forDr, { practitionerId: OTHER_DR, dayIso: '2026-08-10' })).toBe(false)
  })

  it('an entry not acceptable before its desiredFrom cannot take an earlier slot', async () => {
    const [later] = await addSpaced([{ desiredFrom: '2026-09-01' }])
    expect(matchesFreedSlot(later, { practitionerId: DR, dayIso: '2026-08-10' })).toBe(false)
    expect(matchesFreedSlot(later, { practitionerId: DR, dayIso: '2026-09-01' })).toBe(true)
  })

  it('candidates rank preferred-practitioner matches first, FIFO within each group', async () => {
    const [anyFirst, drSecond, otherThird] = await addSpaced([
      {},
      { practitionerId: DR },
      { practitionerId: OTHER_DR },
    ])
    const candidates = await waitlistCandidatesForSlot(db, repos, {
      practitionerId: DR,
      dayIso: '2026-08-10',
    })
    // OTHER_DR's entry cannot take DR's slot; DR's own match outranks the older "any" entry.
    expect(candidates.map((e) => e.id)).toEqual([drSecond.id, anyFirst.id])
    expect(candidates.map((e) => e.id)).not.toContain(otherThird.id)
  })

  it('a booked entry never comes back as a candidate', async () => {
    const [entry] = await addSpaced([{ practitionerId: DR }])
    await markWaitlistBooked(db, repos, entry.id, 'appt-1', ctx)
    expect(
      await waitlistCandidatesForSlot(db, repos, { practitionerId: DR, dayIso: '2026-08-10' }),
    ).toEqual([])
  })
})

describe('sealing boundary', () => {
  it('the raw Dexie row keeps only patientId and status in clear — the rest rides sealed', async () => {
    const [entry] = await addSpaced([
      {
        practitionerId: DR,
        note: 'motif personnel',
        appointmentType: 'follow-up',
        desiredFrom: '2026-08-15',
      },
    ])
    const raw = (await db.waitlistEntries.get(entry.id)) as unknown as Record<string, unknown>
    expect(raw.enc).toBeDefined()
    expect(raw.patientId).toBe(patientId)
    expect(raw.status).toBe('waiting')
    for (const sealedField of [
      'practitionerId',
      'note',
      'appointmentType',
      'desiredFrom',
      'programId',
    ]) {
      expect(raw[sealedField]).toBeUndefined()
    }
    // Hydration restores them all.
    const hydrated = await repos.waitlistEntries.get(entry.id)
    expect(hydrated?.practitionerId).toBe(DR)
    expect(hydrated?.note).toBe('motif personnel')
    expect(hydrated?.programId).toBe('general-medicine')
    expect(hydrated?.desiredFrom).toBe('2026-08-15')
  })
})
