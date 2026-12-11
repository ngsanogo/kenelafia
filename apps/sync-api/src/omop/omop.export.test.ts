import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { readZipEntries } from '@kenelafia/omop-cdm'
import { createApp } from '../app.js'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { partitionAndStorePatientIdentity } from '../crypto/identityVault.js'
import { bindDeviceToRole, openTestPool, seedSignedInSite } from '../sync/testHelpers.js'
import { sitePseudonymiser } from './pseudonym.js'

/**
 * `GET /api/v1/data/omop`: research-permitted patients only, keyed pseudonyms, shifted dates /
 * birth year; refuse if secret missing or cohort below the floor.
 */
const SECRET = 'test-omop-pseudonym-secret-with-32-characters'
/** `person_source_value` shape from `pseudonym.ts`. */
const PERSON_PSEUDONYM = /PSN(?:-[0-9A-Z]{4}){6}/g

let pool: pg.Pool
const savedSecret = process.env.OMOP_PSEUDONYM_SECRET

beforeAll(async () => {
  pool = await openTestPool()
})

beforeEach(() => {
  process.env.OMOP_PSEUDONYM_SECRET = SECRET
})

afterAll(async () => {
  if (savedSecret === undefined) delete process.env.OMOP_PSEUDONYM_SECRET
  else process.env.OMOP_PSEUDONYM_SECRET = savedSecret
  await pool.end()
})

async function warehouseFacility(): Promise<{
  siteId: string
  etlToken: string
  etlUserId: string
}> {
  const siteId = `test-omop-${randomUUID()}`
  const etlUserId = randomUUID()
  const etl = await bindDeviceToRole(pool, siteId, randomUUID(), etlUserId, 'DataEngineer')
  return { siteId, etlToken: etl.token, etlUserId }
}

/** Push-path store: Patient identity in the vault (export must rejoin for birth year / sex). */
async function seed(
  siteId: string,
  type: string,
  id: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const record =
    type === 'Patient'
      ? await withTenant(pool, siteId, (client) =>
          partitionAndStorePatientIdentity(
            client,
            siteId,
            id,
            { id, kind: type, ...payload },
            requireIdentityKeyring(),
          ),
        )
      : { id, kind: type, ...payload }
  const sealed = encryptPayload(requirePayloadKeyring(), siteId, record)
  await pool.query(
    `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
     VALUES ($1, $2, $3, $4, 1, $5, $6)`,
    [id, siteId, type, JSON.stringify(sealed), `hlc-${id}`, (payload.patientId as string) ?? id],
  )
}

async function patient(siteId: string, birthYear: number): Promise<string> {
  const id = randomUUID()
  await seed(siteId, 'Patient', id, {
    readableId: `CSK-OMOP-${birthYear}`,
    family: 'Omop',
    given: ['Awa'],
    gender: birthYear % 2 ? 'male' : 'female',
    birthDate: `${birthYear}-04-12`,
  })
  return id
}

async function consent(
  siteId: string,
  patientId: string,
  purpose: 'research' | 'secondary-reuse',
  decision: 'permit' | 'deny',
  effectiveDate: string,
): Promise<void> {
  await seed(siteId, 'Consent', randomUUID(), {
    patientId,
    purpose,
    decision,
    effectiveDate,
    updatedAt: `${effectiveDate}T00:00:00.000Z`,
    version: 1,
  })
}

const permitResearch = (siteId: string, patientId: string) =>
  consent(siteId, patientId, 'research', 'permit', '2026-01-01')

async function researchCohort(siteId: string, size: number): Promise<string[]> {
  return Promise.all(
    Array.from({ length: size }, async (_, n) => {
      const id = await patient(siteId, 1990 + n)
      await permitResearch(siteId, id)
      return id
    }),
  )
}

async function encounter(siteId: string, patientId: string, day: string): Promise<string> {
  const id = randomUUID()
  await seed(siteId, 'Encounter', id, {
    patientId,
    status: 'finished',
    periodStart: `${day}T10:00:00.000Z`,
    periodEnd: `${day}T10:20:00.000Z`,
  })
  return id
}

const omop = (token: string) =>
  createApp(pool).request('/api/v1/data/omop', { headers: { Authorization: `Bearer ${token}` } })

const errorCode = async (res: Response) => ((await res.json()) as { code: string }).code

describe('OMOP warehouse export (PostgreSQL integration)', () => {
  it.each([2, 4])(
    'refuses an archive of %i people who permitted research rather than single them out (the floor is five)',
    async (size) => {
      const { siteId, etlToken } = await warehouseFacility()
      await researchCohort(siteId, size)

      const res = await omop(etlToken)

      expect(res.status).toBe(409)
      expect(await errorCode(res)).toBe('data.omop_too_few_persons')
    },
  )

  it('refuses without a pseudonym secret instead of exporting the care UUIDs', async () => {
    const { siteId, etlToken } = await warehouseFacility()
    await researchCohort(siteId, 5)
    delete process.env.OMOP_PSEUDONYM_SECRET

    const res = await omop(etlToken)

    expect(res.status).toBe(503)
    expect(await errorCode(res)).toBe('data.omop_pseudonym_key_missing')
  })

  it('carries only the patients who permitted research, pseudonymised and date-shifted', async () => {
    const { siteId, etlToken } = await warehouseFacility()
    const cohort = await researchCohort(siteId, 5)
    const withoutConsent = await patient(siteId, 1996)
    const encounterId = await encounter(siteId, cohort[0], '2026-03-10')

    const res = await omop(etlToken)

    const entries = readZipEntries(new Uint8Array(await res.arrayBuffer()))
    const manifest = JSON.parse(entries['MANIFEST.json']) as {
      datePolicy: string
      conformance: { conformant: boolean }
    }
    const archive = Object.values(entries).join('\n')
    const p = sitePseudonymiser(SECRET, siteId)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('application/zip')
    expect(res.headers.get('X-Kenelafia-Omop-Persons')).toBe('5')
    expect(res.headers.get('X-Kenelafia-Omop-Without-Consent')).toBe('1')
    expect(manifest.datePolicy).toBe('deidentified')
    expect(manifest.conformance.conformant).toBe(true)
    expect(entries['person.csv'].match(PERSON_PSEUDONYM)?.sort()).toEqual(
      cohort.map((id) => p.person(id)).sort(),
    )
    expect([...cohort, withoutConsent, encounterId].filter((id) => archive.includes(id))).toEqual([])
    expect(archive).not.toContain('Omop')
    // Every patient was born on a 12 April; no exact birth date leaves. A month and day alone would
    // be a coincidence: a visit shifted by its random offset can land on any 12 April.
    for (const year of [1990, 1991, 1992, 1993, 1994, 1996]) {
      expect(archive).not.toContain(`${year}-04-12`)
    }
    expect(entries['person.csv']).not.toMatch(/,4,12,/)
    expect(entries['person.csv']).toContain('1990')
    expect(entries['visit_occurrence.csv']).toContain(p.visit(encounterId))
    expect(entries['visit_occurrence.csv']).not.toContain('2026-03-10')
  })

  it('leaves out a patient who permitted research and then objected to secondary use', async () => {
    const { siteId, etlToken } = await warehouseFacility()
    await researchCohort(siteId, 5)
    const objector = await patient(siteId, 1996)
    await permitResearch(siteId, objector)
    await consent(siteId, objector, 'secondary-reuse', 'deny', '2026-02-01')

    const res = await omop(etlToken)

    const entries = readZipEntries(new Uint8Array(await res.arrayBuffer()))
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Kenelafia-Omop-Persons')).toBe('5')
    expect(res.headers.get('X-Kenelafia-Omop-Without-Consent')).toBe('1')
    expect(entries['person.csv']).not.toContain(sitePseudonymiser(SECRET, siteId).person(objector))
    expect(Object.values(entries).join('\n')).not.toContain(objector)
  })

  it('leaves out a patient whose record was deleted, consent or not', async () => {
    const { siteId, etlToken } = await warehouseFacility()
    await researchCohort(siteId, 5)
    const deleted = await patient(siteId, 1996)
    await permitResearch(siteId, deleted)
    await pool.query('UPDATE entities SET deleted_at = now() WHERE site_id = $1 AND id = $2', [
      siteId,
      deleted,
    ])

    const res = await omop(etlToken)

    const entries = readZipEntries(new Uint8Array(await res.arrayBuffer()))
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Kenelafia-Omop-Persons')).toBe('5')
    expect(entries['person.csv']).not.toContain(sitePseudonymiser(SECRET, siteId).person(deleted))
  })

  it('records in the access journal who took the archive', async () => {
    const { siteId, etlToken, etlUserId } = await warehouseFacility()
    await researchCohort(siteId, 5)

    const res = await omop(etlToken)

    const { rows } = await pool.query<{ user_id: string; target_type: string }>(
      `SELECT user_id::text, target_type FROM access_audit WHERE site_id = $1 AND action = 'export'`,
      [siteId],
    )
    expect(res.status).toBe(200)
    expect(rows).toEqual([{ user_id: etlUserId, target_type: 'DataFeedOmop' }])
  })

  it('refuses a clinical role without warehouse:read', async () => {
    const physician = await seedSignedInSite(pool)

    const res = await omop(physician.token)

    expect(res.status).toBe(403)
  })
})
