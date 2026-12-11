import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import type { WriteContext } from './repository'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import {
  recordAllergy,
  resolveAllergy,
  listActivePatientAllergies,
  listPatientAllergies,
  countActivePatientAllergies,
  AllergenLabelRequiredError,
  AllergyAlreadyActiveError,
  UnknownAllergenError,
} from './allergies'

/**
 * These repositories are built WITH a DEK, on purpose: `makeRepositories(db)` with no key writes
 * CLEARTEXT rows, so every test would pass even against code that bypasses decryption.
 * `allergenLabel` is sealed (`sealOptions.ts` keeps only patientId/clinicalStatus/recordedAt
 * cleartext), which a plaintext suite could never catch.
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
  dbName = `test-allergy-${counter++}`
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

describe('recordAllergy / listActivePatientAllergies', () => {
  it('creates an active structured allergy from the catalog', async () => {
    const a = await recordAllergy(
      db,
      repos,
      {
        patientId,
        allergenCode: 'PENICILLINE',
        reaction: 'Urticaire',
        reactionSeverity: 'moderate',
      },
      ctx,
    )
    expect(a.clinicalStatus).toBe('active')
    expect(a.allergenLabel).toBe('Pénicilline')
    expect(a.category).toBe('medication')
    expect((await listActivePatientAllergies(db, repos, patientId)).map((x) => x.id)).toEqual([a.id])
  })

  it('requires a custom label for AUTRE', async () => {
    await expect(
      recordAllergy(db, repos, { patientId, allergenCode: 'AUTRE' }, ctx),
    ).rejects.toBeInstanceOf(AllergenLabelRequiredError)
    const a = await recordAllergy(
      db,
      repos,
      { patientId, allergenCode: 'AUTRE', customLabel: 'Colorant alimentaire' },
      ctx,
    )
    expect(a.allergenLabel).toBe('Colorant alimentaire')
  })

  it('rejects unknown allergen codes', async () => {
    await expect(
      recordAllergy(db, repos, { patientId, allergenCode: 'MARTIEN' }, ctx),
    ).rejects.toBeInstanceOf(UnknownAllergenError)
  })

  it('refuses a second active record of the same allergen, and takes it again once resolved', async () => {
    const first = await recordAllergy(db, repos, { patientId, allergenCode: 'ARACHIDE' }, ctx)
    await expect(
      recordAllergy(db, repos, { patientId, allergenCode: 'ARACHIDE' }, ctx),
    ).rejects.toBeInstanceOf(AllergyAlreadyActiveError)
    // A free-text allergen is the same one when its name is, whatever the case or the spaces.
    await recordAllergy(db, repos, { patientId, allergenCode: 'AUTRE', customLabel: 'Iode' }, ctx)
    await expect(
      recordAllergy(db, repos, { patientId, allergenCode: 'AUTRE', customLabel: ' iode ' }, ctx),
    ).rejects.toBeInstanceOf(AllergyAlreadyActiveError)
    await recordAllergy(db, repos, { patientId, allergenCode: 'AUTRE', customLabel: 'Latex' }, ctx)

    await resolveAllergy(db, repos, first.id, ctx)
    await recordAllergy(db, repos, { patientId, allergenCode: 'ARACHIDE' }, ctx)
    expect(
      (await listActivePatientAllergies(db, repos, patientId)).map((a) => a.allergenLabel).sort(),
    ).toEqual(['Arachide', 'Iode', 'Latex'])
  })

  it('resolve marks allergy resolved and drops from active list', async () => {
    const a = await recordAllergy(db, repos, { patientId, allergenCode: 'ARACHIDE' }, ctx)
    await resolveAllergy(db, repos, a.id, ctx, { reason: 'Test negatif' })
    expect(await listActivePatientAllergies(db, repos, patientId)).toHaveLength(0)
    expect((await listPatientAllergies(db, repos, patientId))[0]?.clinicalStatus).toBe('resolved')
  })

  /**
   * The tests above never assert on a sealed field READ BACK. `allergenLabel` is sealed, so a raw
   * Dexie read would hand back no allergen name; this pins that the round-trip decrypts it.
   */
  it('the allergen NAME survives the round-trip through the sealed store', async () => {
    await recordAllergy(db, repos, { patientId, allergenCode: 'PENICILLINE' }, ctx)

    // Ground truth: the label really is absent from the row at rest — this is not a mocked setup.
    const raw = await db.allergies.where('[del+patientId]').equals([0, patientId]).toArray()
    expect(raw[0]?.enc).toBeDefined()
    expect(raw[0]?.allergenLabel).toBeUndefined()

    // What the clinician must see: the allergen, not just "there is an allergy".
    const listed = await listPatientAllergies(db, repos, patientId)
    expect(listed[0]?.allergenLabel).toBe('Pénicilline')
    expect(listed[0]?.category).toBe('medication')

    const active = await listActivePatientAllergies(db, repos, patientId)
    expect(active[0]?.allergenLabel).toBe('Pénicilline')
    expect(await countActivePatientAllergies(db, repos, patientId)).toBe(1)
  })
})
