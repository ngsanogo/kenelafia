/**
 * Import writes through the same sealed path as the registration form, so this suite runs
 * under a real session DEK, like patients.test.ts (a keyless `makeRepositories(db)` writes
 * cleartext without failing).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { buildPatientIndex } from './patientIndex'
import { importPatients } from './patientImport'
import { parsePatientImportCsv } from '@kenelafia/domain/patientImport'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const TODAY = new Date('2026-07-23T12:00:00Z')

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

function rowsFrom(csv: string) {
  const parsed = parsePatientImportCsv(csv, TODAY)
  if (!parsed.ok) throw new Error(`parse failed: ${parsed.code}`)
  expect(parsed.errors).toEqual([])
  return parsed.rows
}

beforeEach(async () => {
  dbName = `test-patient-import-${dbCounter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('importPatients', () => {
  it('creates sealed records with allocated readable ids and updates the index', async () => {
    const index = await buildPatientIndex(db, kp)
    const rows = rowsFrom(
      'family,given,gender,birth_date,phone\nTraoré,Awa,F,1994-05-02,00123456\nKeita,Moussa,M,1988',
    )
    const progress: [number, number][] = []
    const outcome = await importPatients({ repos, index }, rows, ctx, (done, total) =>
      progress.push([done, total]),
    )

    expect(outcome).toMatchObject({
      created: 2,
      skippedExactDuplicates: [],
      possibleDuplicates: [],
    })
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ])

    // Hydrated read-back: the created rows are real product records.
    const raw = await db.patients.where('del').equals(0).toArray()
    const patients = await repos.patients.hydrateRows(raw)
    expect(patients.map((p) => p.family).sort()).toEqual(['Keita', 'Traoré'])
    for (const p of patients) expect(p.readableId).toMatch(/^CSK-/)
    // The new patients are findable through the live index without a rebuild.
    expect(index.findDuplicates({ family: 'Keita', given: ['Moussa'] })).toHaveLength(1)
  })

  it('skips an exact duplicate and reports the existing readable id', async () => {
    await repos.patients.create(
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
    const index = await buildPatientIndex(db, kp)
    const rows = rowsFrom('family,given,gender,birth_date\nTraoré,Awa,F,1994-05-02')
    const outcome = await importPatients({ repos, index }, rows, ctx)

    expect(outcome.created).toBe(0)
    expect(outcome.skippedExactDuplicates).toHaveLength(1)
    expect(outcome.skippedExactDuplicates[0].readableId).toMatch(/^CSK-/)
    const count = await db.patients.where('del').equals(0).count()
    expect(count).toBe(1)
  })

  it('imports a NEAR match (accent variant) but flags the line for review', async () => {
    await repos.patients.create(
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
    const index = await buildPatientIndex(db, kp)
    // Same phonetic name, different birth date: a plausible homonym, not an
    // exact duplicate — dropping her would lose a real patient.
    const rows = rowsFrom('family,given,gender,birth_date\nTraore,Awa,F,1992-01-15')
    const outcome = await importPatients({ repos, index }, rows, ctx)

    expect(outcome.created).toBe(1)
    expect(outcome.skippedExactDuplicates).toEqual([])
    expect(outcome.possibleDuplicates.map((d) => d.line)).toEqual([2])
    const count = await db.patients.where('del').equals(0).count()
    expect(count).toBe(2)
  })

  const HEADER = 'family,given,gender,birth_date,phone,village'
  const importFile = async (...lines: string[]) => {
    const index = await buildPatientIndex(db, kp)
    return importPatients({ repos, index }, rowsFrom([HEADER, ...lines].join('\n')), ctx)
  }

  it('creates both twins, and two people who share a surname and a year', async () => {
    const outcome = await importFile(
      'Traoré,Adama,F,2024-02-03,00112233,Kati',
      'Traoré,Awa,F,2024-02-03,00112233,Kati',
      'Diarra,Aminata,F,1990,,Kati',
      'Diarra,Awa,F,1990,,Kati',
    )

    expect(outcome).toMatchObject({ created: 4, skippedExactDuplicates: [] })
    // The twins share a phone number and a birthday: someone looks. The two women of 1990 do not.
    expect(outcome.possibleDuplicates.map((d) => d.line)).toEqual([3])
  })

  it('creates both newborns who have a number for a name', async () => {
    const outcome = await importFile(
      'Traoré,Jumeau 1,F,2026-02-03,,Kati',
      'Traoré,Jumeau 2,F,2026-02-03,,Kati',
    )

    expect(outcome).toMatchObject({ created: 2, skippedExactDuplicates: [] })
  })

  it('a file imported twice creates nobody twice', async () => {
    const lines = ['Traoré,Awa,F,1994-05-02,,', 'Keita,Moussa Sékou,M,1988,00112233,Kati']
    await importFile(...lines)
    const again = await importFile(...lines)

    expect(again.created).toBe(0)
    expect(again.skippedExactDuplicates.map((s) => s.line)).toEqual([2, 3])
  })

  it('a birth year alone does not make two namesakes of different villages one person', async () => {
    await importFile('Traoré,Awa,F,1990,,Kati')
    const outcome = await importFile(
      'Traoré,Awa,F,1990,,Sanankoroba',
      'Traoré,Awa,M,1990,,Kati',
      'Traoré,Awa,F,1990,00112233,KATI',
    )

    // The last line adds a phone number the record lacks: nothing in it speaks of somebody else.
    expect(outcome.created).toBe(2)
    expect(outcome.possibleDuplicates.map((d) => d.line)).toEqual([2, 3])
    expect(outcome.skippedExactDuplicates.map((s) => s.line)).toEqual([4])
  })
})
