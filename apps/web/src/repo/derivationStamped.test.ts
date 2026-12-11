import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { UnstampedDerivationError } from '@kenelafia/domain/errors'
import { DERIVATION_RULE, derivationProvenance } from '@/clinical/derivation'
import { openPregnancy, correctLmp } from './pregnancy'
import { recordObservation, startEncounter, encounterObservations } from './clinical'

/**
 * A system-derived value must carry its recipe, enforced at the write boundary rather than left
 * to call-site convention. These tests exercise the refusal and the happy path through the real
 * repository.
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

beforeEach(async () => {
  dbName = `test-deriv-${dbCounter++}`
  db = openDb(dbName)
  // WITH a DEK — a repository without one writes in the clear and would read back fields that are
  // sealed in production, turning this suite green while the real path is broken.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

async function anEncounter() {
  const enc = await startEncounter(
    db,
    repos,
    {
      patientId,
      typeCode: 'CONSULTATION',
      typeLabel: 'Consultation',
      at: '2026-03-01T09:00:00.000Z',
    },
    ctx,
  )
  return enc.id
}

describe('a derived Observation cannot be written without its recipe', () => {
  it('refuses a derived value with no provenance', async () => {
    const encounterId = await anEncounter()
    await expect(
      recordObservation(
        db,
        repos,
        {
          encounterId,
          patientId,
          conceptCode: 'imc',
          value: 24.2,
          effectiveDateTime: '2026-03-01T09:00:00.000Z',
          derived: true,
        },
        ctx,
      ),
    ).rejects.toBeInstanceOf(UnstampedDerivationError)
  })

  it('stores the recipe alongside the value, and it survives the seal round-trip', async () => {
    const encounterId = await anEncounter()
    await recordObservation(
      db,
      repos,
      {
        encounterId,
        patientId,
        conceptCode: 'imc',
        value: 24.2,
        effectiveDateTime: '2026-03-01T09:00:00.000Z',
        derived: true,
        derivedFrom: derivationProvenance("$fn.imc($reponse['poids'], $reponse['taille'])"),
      },
      ctx,
    )
    // Read back THROUGH the repository (unsealing), not off the raw Dexie row.
    const [stored] = await encounterObservations(db, repos, encounterId)
    expect(stored.derived).toBe(true)
    expect(stored.derivedFrom?.rule).toBe("$fn.imc($reponse['poids'], $reponse['taille'])")
    expect(stored.derivedFrom?.contentHash).toBeTruthy()
    expect(stored.derivedFrom?.contentVersion).toBeTruthy()
  })

  it('leaves hand-entered values unstamped (a clinician is not a rule)', async () => {
    const encounterId = await anEncounter()
    await recordObservation(
      db,
      repos,
      {
        encounterId,
        patientId,
        conceptCode: 'poids',
        value: 62,
        effectiveDateTime: '2026-03-01T09:00:00.000Z',
      },
      ctx,
    )
    const [stored] = await encounterObservations(db, repos, encounterId)
    expect(stored.derived).toBeFalsy()
    expect(stored.derivedFrom).toBeUndefined()
  })

  it('carries the site configuration a date depends on', async () => {
    const encounterId = await anEncounter()
    await recordObservation(
      db,
      repos,
      {
        encounterId,
        patientId,
        conceptCode: 'date-prochain-rdv',
        value: '2026-04-05',
        effectiveDateTime: '2026-03-01T09:00:00.000Z',
        derived: true,
        derivedFrom: derivationProvenance(DERIVATION_RULE.cpnNextVisitDate, {
          schedule: 'WHO8',
          visitCode: 'CPN2',
        }),
      },
      ctx,
    )
    const [stored] = await encounterObservations(db, repos, encounterId)
    expect(stored.derivedFrom?.params).toEqual({ schedule: 'WHO8', visitCode: 'CPN2' })
  })
})

describe('a pregnancy records the term convention behind its EDD', () => {
  it('stores the convention used at opening', async () => {
    const preg = await openPregnancy(db, repos, patientId, { lmp: '2026-01-01' }, ctx)
    expect(preg.edd).toBe('2026-10-08')
    expect(preg.gestationDays).toBe(280)
  })

  it('stores a non-default convention rather than leaving the EDD unexplainable', async () => {
    const preg = await openPregnancy(
      db,
      repos,
      patientId,
      { lmp: '2026-01-01', gestationDays: 287 },
      ctx,
    )
    expect(preg.gestationDays).toBe(287)
    // Same LMP, different EDD: without the stored convention nothing distinguishes this from a bug.
    expect(preg.edd).toBe('2026-10-15')
  })

  it('keeps the convention in step when the LMP is corrected', async () => {
    const preg = await openPregnancy(db, repos, patientId, { lmp: '2026-01-01' }, ctx)
    const fixed = await correctLmp(db, repos, preg.id, '2026-01-15', ctx, 287)
    expect(fixed.gestationDays).toBe(287)
    expect(fixed.edd).toBe('2026-10-29')
  })
})
