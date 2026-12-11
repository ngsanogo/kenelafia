import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { recordObservation, startEncounter } from './clinical'
import { listPatientHistory } from './patientHistory'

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

async function recordHistory(conceptCode: string, value: string[], date: string) {
  const enc = await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'GEN', typeLabel: 'Consultation', at: date },
    ctx,
  )
  await recordObservation(
    db,
    repos,
    { encounterId: enc.id, patientId, conceptCode, value, effectiveDateTime: date },
    ctx,
  )
}

beforeEach(async () => {
  dbName = `test-history-${dbCounter++}`
  db = openDb(dbName)
  // Built with a DEK, as in production: without one, writes fall back to plaintext and sealed
  // fields would read back fine even if sealing were broken.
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

describe('listPatientHistory', () => {
  it('unions multi-select codes across visits, grouped by family', async () => {
    await recordHistory('atcd-medicaux-codes', ['HTA_CHRONIQUE', 'DIABETE'], '2026-01-10')
    await recordHistory('atcd-familiaux-codes', ['HTA_FAM'], '2026-02-01')
    await recordHistory('atcd-medicaux-codes', ['HTA_CHRONIQUE'], '2026-03-01')

    const rows = await listPatientHistory(db, repos, patientId)
    expect(rows.map((r) => r.code).sort()).toEqual(['DIABETE', 'HTA_CHRONIQUE', 'HTA_FAM'])
    const hta = rows.find((r) => r.code === 'HTA_CHRONIQUE')
    expect(hta?.family).toBe('medical')
    expect(hta?.count).toBe(2)
    expect(hta?.lastSeen).toBe('2026-03-01')
  })

  it('includes CPN facteurs-risque as obstetric family', async () => {
    await recordHistory('facteurs-risque', ['DREPANOCYTOSE', 'ATCD_PREECLAMPSIE'], '2026-04-01')
    const rows = await listPatientHistory(db, repos, patientId)
    expect(rows.every((r) => r.family === 'obstetric')).toBe(true)
    expect(rows.map((r) => r.label)).toContain('Drépanocytose (SS/SC)')
    expect(rows.map((r) => r.label)).toContain(
      'Pré-éclampsie ou éclampsie lors d’une grossesse antérieure',
    )
  })
})
