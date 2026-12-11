import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import type { WriteContext } from './repository'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { PatientIdentifier } from '@/core/identifier'

/**
 * An identifier is directly identifying — a NINA names a person more precisely than a surname
 * does — so it must be sealed like the rest of the record.
 *
 * Sealing is inherited rather than declared: `sealOptions.ts` keeps only `readableId` and
 * `mergedInto` outside the envelope for a Patient, so a new field is sealed by construction. This
 * test reads the raw Dexie row instead of trusting the table, since inheritance is not evidence:
 * a future `clearKeys` entry for a search index would silently unseal the field unnoticed.
 *
 * Repositories are built with a DEK, without which they encrypt nothing and this file would test
 * an unprotected world (`sealedByDefault.test.ts`).
 */

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let dbName: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
}

/** Fabricated digits, real shape (14 + check letter) — a fixture committed forever. */
const NINA = '12345678901234N'

const basePatient = {
  family: 'Diallo',
  given: ['Awa'],
  gender: 'female' as const,
  birthDate: '1990-01-01',
  birthDatePrecision: 'day' as const,
  birthDateEstimated: false,
}

beforeEach(async () => {
  dbName = `test-patient-identifiers-${counter++}`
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
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('identifiers at rest', () => {
  it('never appear in cleartext on the stored row', async () => {
    const identifiers: PatientIdentifier[] = [
      { system: 'nina', value: NINA },
      { system: 'insurance', value: 'AMO-77' },
    ]
    const created = await repos.patients.create({ ...basePatient, identifiers }, ctx)

    // The raw row, straight out of Dexie — no hydration, no repository.
    const row = await db.patients.get(created.id)
    expect(row).toBeDefined()
    expect(row?.enc).toBeDefined()
    expect(row?.identifiers).toBeUndefined()

    // Nothing recognisable anywhere in the serialised row, envelope included: this catches the
    // value leaking through a field this test does not know to name.
    const serialised = JSON.stringify(row)
    expect(serialised).not.toContain(NINA)
    expect(serialised).not.toContain('AMO-77')
  })

  it('come back intact once hydrated under the key', async () => {
    const identifiers: PatientIdentifier[] = [{ system: 'nina', value: NINA }]
    const created = await repos.patients.create({ ...basePatient, identifiers }, ctx)

    const read = await repos.patients.get(created.id)
    expect(read?.identifiers).toEqual(identifiers)
  })
})
