import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import type { WriteContext } from './repository'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { ForbiddenError } from '@kenelafia/api-contract'
import {
  closeMedicationStatement,
  listActivePatientMedicationStatements,
  listPatientMedicationStatements,
  recordMedicationStatement,
  MedicationStatementAlreadyActiveError,
  MedicationStatementLabelRequiredError,
} from './medicationStatements'
import { listPatientOngoingLines, prescribe } from './prescriptions'

/**
 * Built WITH a key: the name of an external treatment is sealed (only patientId, status and
 * recordedAt stay cleartext), and a suite without one would pass against code that skips the seal.
 */

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let dbName: string
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
}

beforeEach(async () => {
  dbName = `test-external-med-${counter++}`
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

const ibuprofen = { code: 'IBUP-400', label: 'Ibuprofène comprimé 400 mg', dci: 'Ibuprofène' }

describe('recordMedicationStatement', () => {
  it('records a treatment taken outside, sealed on disk, and lists it as taken', async () => {
    const s = await recordMedicationStatement(
      db,
      repos,
      {
        patientId,
        source: 'self-medication',
        ...ibuprofen,
        dosage: ' 1 comprimé le soir ',
        sourceDetail: '  ',
      },
      ctx,
    )
    expect(s).toMatchObject({
      status: 'active',
      source: 'self-medication',
      label: 'Ibuprofène comprimé 400 mg',
      dosage: '1 comprimé le soir',
      recordedBy: ctx.userId,
    })
    expect(s.sourceDetail).toBeUndefined()
    const raw = (await db.medicationStatements.get(s.id)) as unknown as Record<string, unknown>
    expect(raw.label).toBeUndefined()
    expect(JSON.stringify(raw)).not.toContain('Ibuprofène')
    expect((await listActivePatientMedicationStatements(db, repos, patientId)).map((x) => x.id)).toEqual(
      [s.id],
    )
  })

  it('refuses a nameless one and a second of the same medicine still taken', async () => {
    await expect(
      recordMedicationStatement(db, repos, { patientId, source: 'traditional', label: '  ' }, ctx),
    ).rejects.toBeInstanceOf(MedicationStatementLabelRequiredError)
    await recordMedicationStatement(
      db,
      repos,
      { patientId, source: 'self-medication', ...ibuprofen },
      ctx,
    )
    await expect(
      recordMedicationStatement(
        db,
        repos,
        { patientId, source: 'other-prescriber', ...ibuprofen, label: 'Ibuprofène 400' },
        ctx,
      ),
    ).rejects.toBeInstanceOf(MedicationStatementAlreadyActiveError)
  })

  it('needs clinical:write', async () => {
    await expect(
      recordMedicationStatement(
        db,
        repos,
        { patientId, source: 'traditional', label: 'Kinkéliba' },
        { ...ctx, role: 'Cashier' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError)
    expect(await listPatientMedicationStatements(db, repos, patientId)).toEqual([])
  })
})

describe('closeMedicationStatement', () => {
  it('takes it off the active list, keeps the row with who closed it, and is idempotent', async () => {
    const s = await recordMedicationStatement(
      db,
      repos,
      { patientId, source: 'traditional', label: 'Tisane de kinkéliba' },
      ctx,
    )
    const closed = await closeMedicationStatement(db, repos, s.id, 'stopped', ctx)
    expect(closed).toMatchObject({ status: 'stopped', closedBy: ctx.userId })
    expect(await listActivePatientMedicationStatements(db, repos, patientId)).toEqual([])
    expect((await listPatientMedicationStatements(db, repos, patientId)).map((x) => x.status)).toEqual([
      'stopped',
    ])
    const again = await closeMedicationStatement(db, repos, s.id, 'entered-in-error', ctx)
    expect(again?.status).toBe('stopped')
    // Once closed, the same medicine can be recorded again: the patient took it up again.
    await recordMedicationStatement(
      db,
      repos,
      { patientId, source: 'traditional', label: 'Tisane de kinkéliba' },
      ctx,
    )
  })
})

describe('listPatientOngoingLines', () => {
  it('adds what is taken outside to the active prescriptions, named for the screen', async () => {
    const rx = await prescribe(
      db,
      repos,
      {
        patientId,
        lines: [{ code: 'PARA-500', label: 'Paracétamol comprimé 500 mg', dosage: '1 comprimé' }],
      },
      ctx,
    )
    const s = await recordMedicationStatement(
      db,
      repos,
      { patientId, source: 'self-medication', ...ibuprofen },
      ctx,
    )
    const plain = await listPatientOngoingLines(db, repos, patientId)
    expect(plain.map((l) => l.code)).toEqual(['PARA-500', 'IBUP-400'])
    expect(plain[1]).toEqual({ ...ibuprofen, dosage: '' })

    const named = await listPatientOngoingLines(db, repos, patientId, {
      excludePrescriptionId: rx.id,
      externalLabel: (x) => `${x.label} [${x.id === s.id ? 'outside' : '?'}]`,
    })
    expect(named.map((l) => l.label)).toEqual(['Ibuprofène comprimé 400 mg [outside]'])

    await closeMedicationStatement(db, repos, s.id, 'entered-in-error', ctx)
    expect((await listPatientOngoingLines(db, repos, patientId)).map((l) => l.code)).toEqual([
      'PARA-500',
    ])
  })
})
