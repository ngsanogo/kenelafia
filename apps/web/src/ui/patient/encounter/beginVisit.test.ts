import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { finishEncounter, listEncounters } from '@/repo/clinical'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient, User } from '@kenelafia/domain/entities'
import { beginVisit, visitNeedsSetup } from './beginVisit'

describe('visitNeedsSetup', () => {
  it('keeps the rank/date gate for CPN only', () => {
    expect(visitNeedsSetup('cpn')).toBe(true)
    expect(visitNeedsSetup('vitals')).toBe(false)
    expect(visitNeedsSetup('malaria')).toBe(false)
    expect(visitNeedsSetup('general-medicine')).toBe(false)
    expect(visitNeedsSetup('pediatrics')).toBe(false)
    expect(visitNeedsSetup('surgery')).toBe(false)
  })
})

/** Same patient, clinician, day and programme: resume the open visit instead of creating another. */
describe('beginVisit — one open visit, resumed rather than duplicated', () => {
  let counter = 0
  let db: KenelafiaDB
  let repos: Repositories
  let dbName: string
  let rt: AppRuntime
  let patient: Patient

  const ctxOf = (userId: string): WriteContext => ({
    siteId: 'site-1',
    deviceId: 'device-1',
    userId,
    role: 'Physician',
  })
  const sessionOf = (userId: string): Session => ({
    user: { id: userId, kind: 'User', name: userId, role: 'Physician' } as unknown as User,
    ctx: ctxOf(userId),
  })
  const amadou = sessionOf('dr-amadou')

  beforeEach(async () => {
    dbName = `test-begin-visit-${counter++}`
    db = openDb(dbName)
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    repos = makeRepositories(db, kp)
    rt = { db, repos } as unknown as AppRuntime
    patient = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Modibo'],
        gender: 'male',
        birthDate: '1980-06-30',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctxOf('dr-amadou'),
    )
  })

  afterEach(async () => {
    db.close()
    await Dexie.delete(dbName)
  })

  const visitIds = async () => (await listEncounters(db, repos, patient.id)).map((e) => e.id)
  const start = (session: Session, programId: 'general-medicine' | 'malaria', date = '2026-10-14') =>
    beginVisit(rt, session, { patient, programId, date })

  it('a second "Démarrer" on the same day resumes the open visit and writes nothing', async () => {
    const first = await start(amadou, 'general-medicine')
    const again = await start(amadou, 'general-medicine')
    expect(again.id).toBe(first.id)
    expect(await visitIds()).toEqual([first.id])
  })

  it('two presses at the same moment still open one visit', async () => {
    const [a, b] = await Promise.all([
      start(amadou, 'general-medicine'),
      start(amadou, 'general-medicine'),
    ])
    expect(b.id).toBe(a.id)
    expect(await visitIds()).toEqual([a.id])
  })

  it('a finished visit is not resumed: the next one is new', async () => {
    const first = await start(amadou, 'general-medicine')
    await finishEncounter(db, repos, first.id, '2026-10-14T11:00:00.000Z', ctxOf('dr-amadou'))
    const next = await start(amadou, 'general-medicine')
    expect(next.id).not.toBe(first.id)
    expect((await visitIds()).sort()).toEqual([first.id, next.id].sort())
  })

  it('another programme, another clinician or another day opens its own visit', async () => {
    const general = await start(amadou, 'general-medicine')
    const malaria = await start(amadou, 'malaria')
    const colleague = await start(sessionOf('dr-keita'), 'general-medicine')
    const tomorrow = await start(amadou, 'general-medicine', '2026-10-15')
    const ids = [general.id, malaria.id, colleague.id, tomorrow.id]
    expect(new Set(ids).size).toBe(4)
    expect((await visitIds()).sort()).toEqual([...ids].sort())
  })
})
