import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from './db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import {
  LABOR_ENCOUNTER_TYPE,
  findOpenEncounter,
  finishEncounter,
  listOpenEncounters,
  startEncounter,
} from './clinical'
import { resumableVisit } from './clinicalTimeline'

let counter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string

const ctxOf = (userId: string): WriteContext => ({
  siteId: 'site-1',
  deviceId: 'device-1',
  userId,
  role: 'Physician',
})

beforeEach(async () => {
  dbName = `test-resumable-visit-${counter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const patient = await repos.patients.create(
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
  patientId = patient.id
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

const visit = (userId: string, at: string, typeCode = 'MG') =>
  startEncounter(db, repos, { patientId, typeCode, typeLabel: typeCode, at }, ctxOf(userId))

describe('resumableVisit / listOpenEncounters', () => {
  it('the chip resumes this clinician’s visit still in progress, the most recent one', async () => {
    await visit('dr-amadou', '2026-10-13')
    const today = await visit('dr-amadou', '2026-10-14')
    expect((await resumableVisit(db, repos, patientId, 'dr-amadou'))?.encounter.id).toBe(today.id)
  })

  it('a finished visit or a colleague’s visit is not resumed', async () => {
    const mine = await visit('dr-amadou', '2026-10-14')
    await finishEncounter(db, repos, mine.id, '2026-10-14T11:00:00.000Z', ctxOf('dr-amadou'))
    const colleague = await visit('dr-keita', '2026-10-14')
    expect(await resumableVisit(db, repos, patientId, 'dr-amadou')).toBeUndefined()
    // …while the chart still lists the colleague's visit as open, for anyone to see.
    expect((await listOpenEncounters(db, repos, patientId)).map((e) => e.id)).toEqual([colleague.id])
  })

  it('a labour in progress is not a visit: a general visit that day opens its own', async () => {
    await visit('dr-amadou', '2026-10-14', LABOR_ENCOUNTER_TYPE.code)
    const generalVisitThatDay = {
      patientId,
      practitionerId: 'dr-amadou',
      day: '2026-10-14',
      programId: 'general-medicine',
    } as const

    expect(await listOpenEncounters(db, repos, patientId)).toEqual([])
    expect(await resumableVisit(db, repos, patientId, 'dr-amadou')).toBeUndefined()
    expect(await findOpenEncounter(db, repos, generalVisitThatDay)).toBeUndefined()

    const general = await visit('dr-amadou', '2026-10-14')
    expect((await findOpenEncounter(db, repos, generalVisitThatDay))?.id).toBe(general.id)
  })

  it('with the programme read off the visit type, for the form that reopens', async () => {
    await visit('dr-amadou', '2026-10-14', 'PALU')
    expect((await resumableVisit(db, repos, patientId, 'dr-amadou'))?.programId).toBe('malaria')
  })
})
