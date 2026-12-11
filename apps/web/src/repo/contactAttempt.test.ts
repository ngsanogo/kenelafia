import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import {
  hideContactedRecalls,
  recallKey,
  recentlyContactedKeys,
  recordContactAttempt,
} from './contactAttempt'

/**
 * Pins the sealed round-trip, the append-only history, and the dedup key used to hide an
 * already-worked worklist line.
 */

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

const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString()

beforeEach(async () => {
  dbName = `test-ca-${dbCounter++}`
  db = openDb(dbName)
  // A real DEK: `note` is sealed, so writing without a key would defeat the round-trip assertion.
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
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1994-05-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  await db.delete()
})

describe('recordContactAttempt — sealed persistence', () => {
  it('reads channel, outcome, at and the sealed note back intact', async () => {
    const a = await recordContactAttempt(
      db,
      repos,
      {
        patientId,
        dueCode: 'appt-1',
        channel: 'phone',
        outcome: 'no-answer',
        note: 'ligne occupée',
      },
      ctx,
    )
    const back = await repos.contactAttempts.get(a.id)
    expect(back?.channel).toBe('phone')
    expect(back?.outcome).toBe('no-answer')
    expect(back?.at).toBeTruthy()
    expect(back?.note).toBe('ligne occupée')

    // Ground truth: the note is sealed at rest; the dedup clearKeys stay readable without a key.
    const raw = await db.contactAttempts.get(a.id)
    expect(raw?.enc).toBeDefined()
    expect(raw?.note).toBeUndefined()
    expect(raw?.patientId).toBe(patientId)
    expect(raw?.dueCode).toBe('appt-1')
    expect(raw?.at).toBe(back?.at)
  })
})

describe('recordContactAttempt — append-only history', () => {
  it('a second attempt for the same (patient, recall) is a NEW row; the latest wins; the first is untouched', async () => {
    const first = await recordContactAttempt(
      db,
      repos,
      {
        patientId,
        dueCode: 'appt-1',
        channel: 'phone',
        outcome: 'no-answer',
        at: daysAgo(2),
      },
      ctx,
    )
    const second = await recordContactAttempt(
      db,
      repos,
      {
        patientId,
        dueCode: 'appt-1',
        channel: 'home-visit',
        outcome: 'reached',
        at: nowIso(),
      },
      ctx,
    )
    expect(second.id).not.toBe(first.id)
    const count = await db.contactAttempts
      .where('[del+patientId+dueCode]')
      .equals([0, patientId, 'appt-1'])
      .count()
    expect(count).toBe(2) // both rows kept — append-only

    const secondBack = await repos.contactAttempts.get(second.id)
    expect(secondBack?.outcome).toBe('reached')

    // The first attempt is not mutated by the second.
    const firstBack = await repos.contactAttempts.get(first.id)
    expect(firstBack?.outcome).toBe('no-answer')
  })
})

describe('recentlyContactedKeys — the worklist dedup input', () => {
  it('returns the recall key of a live attempt within the window and excludes an older one', async () => {
    await recordContactAttempt(
      db,
      repos,
      {
        patientId,
        dueCode: 'appt-recent',
        channel: 'phone',
        outcome: 'no-answer',
        at: nowIso(),
      },
      ctx,
    )
    await recordContactAttempt(
      db,
      repos,
      {
        patientId,
        dueCode: 'appt-old',
        channel: 'phone',
        outcome: 'no-answer',
        at: daysAgo(30),
      },
      ctx,
    )
    const keys = await recentlyContactedKeys(db, daysAgo(7))
    // The worklist hides a line whose (patientId, appointmentId) key is in this set — no double call.
    expect(keys.has(recallKey(patientId, 'appt-recent'))).toBe(true)
    // An attempt older than the recency window does not hide the line — it resurfaces for a retry.
    expect(keys.has(recallKey(patientId, 'appt-old'))).toBe(false)
  })
})

describe('hideContactedRecalls — a contacted worklist line is masked on the next reload', () => {
  it('drops exactly the recall lines whose key is in the contacted set', () => {
    const lines = [
      { patientId: 'p1', id: 'a1' },
      { patientId: 'p1', id: 'a2' },
      { patientId: 'p2', id: 'a3' },
    ]
    const contacted = new Set([recallKey('p1', 'a2')])
    expect(hideContactedRecalls(lines, contacted).map((l) => l.id)).toEqual(['a1', 'a3'])
  })

  it('end to end: recording an attempt for a line hides it from the worklist reload', async () => {
    // A worklist line is an overdue appointment `{ patientId, id }`; the id is the recall key.
    const line = { patientId, id: 'appt-42' }
    const before = hideContactedRecalls([line], await recentlyContactedKeys(db, daysAgo(7)))
    expect(before.map((l) => l.id)).toEqual(['appt-42'])
    // dueCode here is the overdue appointment's id.
    await recordContactAttempt(
      db,
      repos,
      { patientId, dueCode: line.id, channel: 'phone', outcome: 'no-answer' },
      ctx,
    )
    // The very next reload hides the line — a peer station will not call the same patient.
    const after = hideContactedRecalls([line], await recentlyContactedKeys(db, daysAgo(7)))
    expect(after).toEqual([])
  })
})

describe('RBAC', () => {
  it('a role without clinical:write cannot record a contact attempt', async () => {
    await expect(
      recordContactAttempt(
        db,
        repos,
        { patientId, dueCode: 'appt-1', channel: 'phone', outcome: 'reached' },
        { ...ctx, role: 'Cashier' },
      ),
    ).rejects.toThrow(/not authorized for role/)
  })
})
