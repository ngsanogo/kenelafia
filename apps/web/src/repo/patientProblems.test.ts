import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { correctObservation, recordObservation, startEncounter } from './clinical'
import { listPatientProblems } from './patientProblems'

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
}

/** Records a coded diagnosis at `date` in its own encounter; returns the Observation. */
async function diagnose(code: string, date: string, conceptCode = 'diagnostic-general') {
  const enc = await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'GEN', typeLabel: 'Consultation', at: date },
    ctx,
  )
  return recordObservation(
    db,
    repos,
    { encounterId: enc.id, patientId, conceptCode, value: code, effectiveDateTime: date },
    ctx,
  )
}

beforeEach(async () => {
  dbName = `test-problems-${dbCounter++}`
  db = openDb(dbName)
  // Repositories built with a DEK, as in production: without a key the repo writes in cleartext,
  // so sealed fields read back from the raw row and the suite can stay green on broken code.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('listPatientProblems', () => {
  it('aggregates coded diagnoses (dedup, count, first/last), most recent first', async () => {
    await diagnose('PALUDISME', '2026-01-10')
    await diagnose('DIABETE-TYPE-2', '2026-03-01')
    await diagnose('PALUDISME', '2026-06-01') // seen again

    const problems = await listPatientProblems(db, repos, patientId)
    expect(problems.map((p) => p.code)).toEqual(['PALUDISME', 'DIABETE-TYPE-2']) // by lastSeen desc

    const palu = problems[0]
    expect(palu).toMatchObject({
      count: 2,
      firstSeen: '2026-01-10',
      lastSeen: '2026-06-01',
    })
    expect(palu.label).toMatch(/Paludisme/)
    expect(problems[1]).toMatchObject({ code: 'DIABETE-TYPE-2', count: 1 })
    // The project ships no ICD-10 code: a problem carries one only from an operator's coding pack.
    expect(problems.map((p) => p.icd10)).toEqual([undefined, undefined])
  })

  it('mixes obstetric and general diagnoses (any isDiagnosis concept)', async () => {
    await diagnose('PREECLAMPSIE', '2026-02-01', 'diagnostic-obstetrical')
    await diagnose('HTA-ESSENTIELLE', '2026-02-02')
    const problems = await listPatientProblems(db, repos, patientId)
    expect(problems.map((p) => p.code).sort()).toEqual(['HTA-ESSENTIELLE', 'PREECLAMPSIE'])
  })

  it('excludes a corrected (superseded) diagnosis, keeping only the correction', async () => {
    const obs = await diagnose('PALUDISME', '2026-05-01')
    await correctObservation(db, repos, obs.id, 'DENGUE', ctx)

    const problems = await listPatientProblems(db, repos, patientId)
    expect(problems.map((p) => p.code)).toEqual(['DENGUE'])
  })

  it('returns an empty list when no diagnosis was recorded', async () => {
    expect(await listPatientProblems(db, repos, patientId)).toEqual([])
  })
})
