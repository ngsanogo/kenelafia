import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { mergePatients } from '@/repo/patients'
import { buildPatientIndex } from '@/repo/patientIndex'
import type { Draft, WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'
import { nowIso } from '@/core/clock'
import { findRecordByNumber } from './subjectRecordLookup'

/**
 * Record-number lookup on a sealed DB: whole match (any case), confirm name, and still find a
 * merged record by any of its ids.
 */

let counter = 0
let db: KenelafiaDB
let dbName: string
let repos: Repositories
let kp: SessionKeyProvider
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

function draft(family: string, given: string[]): Draft<Patient, never> {
  return {
    family,
    given,
    gender: 'female',
    birthDate: '1990-01-01',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
  } as Draft<Patient, never>
}

beforeEach(async () => {
  dbName = `test-subject-lookup-${counter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('findRecordByNumber', () => {
  it('finds an active record by its whole number, any case, with its name', async () => {
    const awa = await repos.patients.create(draft('Konaté', ['Awa']), ctx)
    await repos.patients.create(draft('Diarra', ['Moussa']), ctx)
    const patientIndex = await buildPatientIndex(db, kp)

    const found = await findRecordByNumber({ db, patientIndex }, `  ${awa.readableId.toLowerCase()} `)
    expect(found).toEqual({
      patientId: awa.id,
      recordNumber: awa.readableId,
      name: expect.stringContaining('Awa'),
    })
    expect(await findRecordByNumber({ db, patientIndex }, awa.readableId.slice(0, -1))).toBeNull()
    expect(await findRecordByNumber({ db, patientIndex }, 'CSK-NOPE')).toBeNull()
  })

  it('still finds a record merged into another, without reading its sealed name', async () => {
    const survivor = await repos.patients.create(draft('Traoré', ['Ali']), ctx)
    const duplicate = await repos.patients.create(draft('Traore', ['Ali']), ctx)
    await mergePatients(db, repos, survivor.id, duplicate.id, ctx, {
      actor: { ...ctx, userName: 'Test' },
    })
    const patientIndex = await buildPatientIndex(db, kp)

    const found = await findRecordByNumber({ db, patientIndex }, duplicate.readableId)
    expect(found).toEqual({ patientId: duplicate.id, recordNumber: duplicate.readableId, name: '' })
  })
})
