/**
 * Warehouse landing zone against real PostgreSQL: consent, allow-list, erasure and offboarding.
 */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import '@kenelafia/config/env/load'
import { createPool, databaseUrl, runMigrations, withTenant } from '../db/db.js'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { upsertPatientIdentity } from '../crypto/identityVault.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { erasePatientSubject } from '../sites/entityPurge.js'
import { requireDatabase } from '../test/support.js'
import { shiftedDay, sitePseudonymiser } from '../omop/pseudonym.js'
import { extractSiteToOpsExtract } from './opsExtract.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
// Site ids longer than 51 chars have no analytic schema name (`ops_extract.omop_schema_name`).
const PREFIX = 'tox-'
const SECRET = 'test-omop-pseudonym-secret-with-32-characters'

let pool: pg.Pool

async function seedSite(): Promise<string> {
  const id = `${PREFIX}${randomUUID()}`
  await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'ops-extract', 'OPX')`, [id])
  return id
}

async function seed(
  site: string,
  type: string,
  payload: Record<string, unknown>,
  opts: { id?: string; deleted?: boolean } = {},
): Promise<string> {
  const id = opts.id ?? randomUUID()
  const sealed = encryptPayload(requirePayloadKeyring(), site, { id, kind: type, ...payload })
  const subject = type === 'Patient' ? id : ((payload.patientId as string | undefined) ?? null)
  await pool.query(
    `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, deleted_at, subject_id)
     VALUES ($1, $2, $3, $4, 1, $5, $6, $7)`,
    [id, site, type, JSON.stringify(sealed), `hlc-${id}`, opts.deleted ? new Date() : null, subject],
  )
  return id
}

const consent = (site: string, patientId: string, decision: 'permit' | 'deny', over = {}) =>
  seed(site, 'Consent', {
    patientId,
    purpose: 'research',
    decision,
    effectiveDate: '2026-01-01',
    updatedAt: '2026-01-01T00:00:00.000Z',
    version: 1,
    ...over,
  })

async function landing(site: string) {
  const { rows } = await pool.query<{
    entity_type: string
    entity_id: string
    person_key: string
    payload: Record<string, unknown>
  }>(
    `SELECT entity_type, entity_id, person_key, payload FROM ops_extract.entities
      WHERE site_id = $1 ORDER BY entity_type, entity_id`,
    [site],
  )
  return rows
}

const schemaOf = async (site: string): Promise<string> =>
  (await pool.query<{ s: string }>('SELECT ops_extract.omop_schema_name($1) AS s', [site])).rows[0].s

/** Stand-in for the dbt-built schema — only what the forgetting functions must reach. */
async function seedAnalyticSchema(site: string, persons: string[]): Promise<string> {
  const s = await schemaOf(site)
  await pool.query(`CREATE SCHEMA "${s}"`)
  await pool.query(`CREATE TABLE "${s}".person (person_id int, person_source_value varchar(50))`)
  await pool.query(`CREATE TABLE "${s}".observation (observation_id int, person_id int)`)
  await pool.query(`CREATE TABLE "${s}".cdm_source (cdm_source_name text)`)
  for (const [i, key] of persons.entries()) {
    await pool.query(`INSERT INTO "${s}".person VALUES ($1, $2)`, [i + 1, key])
    await pool.query(`INSERT INTO "${s}".observation VALUES ($1, $1)`, [i + 1])
  }
  await pool.query(`INSERT INTO "${s}".cdm_source VALUES ('kept')`)
  return s
}

async function cleanup(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM sites WHERE id LIKE $1`, [
    `${PREFIX}%`,
  ])
  for (const { id } of rows) await pool.query('SELECT ops_extract.forget_site($1)', [id])
}

beforeAll(async () => {
  process.env.DATABASE_URL = TEST_DB
  pool = createPool()
  await requireDatabase(pool)
  await runMigrations(pool)
  await cleanup()
})

afterAll(async () => {
  await cleanup()
  await pool.end()
})

describe('extractSiteToOpsExtract', () => {
  it('copies the consenting patients only, as allow-listed fields with shifted dates', async () => {
    const site = await seedSite()
    const p = sitePseudonymiser(SECRET, site)

    const awa = await seed(site, 'Patient', {
      family: 'Traoré',
      given: ['Awa'],
      phone: '+223 00 11 22 33',
      identifiers: [{ system: 'NINA', value: 'NINA-778899' }],
      gender: 'female',
      birthDate: '1990-05-15',
    })
    await consent(site, awa, 'permit')
    const visit = await seed(site, 'Encounter', {
      patientId: awa,
      status: 'finished',
      periodStart: '2026-03-10T09:00:00.000Z',
      periodEnd: '2026-03-10T09:30:00.000Z',
      type: { coding: [{ system: 'local', code: 'CS' }], text: 'Consultation de Mme Traoré' },
    })
    const firstWeight = await seed(site, 'Observation', {
      patientId: awa,
      encounterId: visit,
      conceptCode: 'poids',
      valueType: 'quantity',
      value: 61,
      unitCode: 'kg',
      status: 'final',
      effectiveDateTime: '2026-03-10T09:05:00.000Z',
    })
    await seed(site, 'Observation', {
      patientId: awa,
      encounterId: visit,
      conceptCode: 'poids',
      valueType: 'quantity',
      value: 62,
      unitCode: 'kg',
      status: 'corrected',
      supersedes: firstWeight,
      effectiveDateTime: '2026-03-10T09:05:00.000Z',
    })
    await seed(site, 'Observation', {
      patientId: awa,
      encounterId: visit,
      conceptCode: 'motif',
      valueType: 'string',
      value: 'Says her neighbour Moussa hit her',
      status: 'final',
      effectiveDateTime: '2026-03-10T09:06:00.000Z',
    })
    await seed(site, 'Condition', {
      patientId: awa,
      code: 'diab',
      label: 'Diabète de Mme Traoré',
      icd10: 'U99.0',
      clinicalStatus: 'active',
      recordedAt: '2026-03-10',
    })
    await seed(site, 'Prescription', {
      patientId: awa,
      encounterId: visit,
      prescriberId: randomUUID(),
      prescribedAt: '2026-03-10T09:20:00.000Z',
      status: 'active',
      lines: [
        {
          code: 'AMOX500',
          label: 'Amoxicilline',
          dosage: '1 cp matin et soir',
          instructions: 'avec le repas du soir',
          quantity: 14,
          durationDays: 7,
        },
      ],
    })
    // Invoice is not an analytic input — must never reach the landing zone.
    await seed(site, 'Invoice', { patientId: awa, total: 5000 })

    const noConsent = await seed(site, 'Patient', { gender: 'male', birthDate: '1980-01-01' })
    await seed(site, 'Encounter', {
      patientId: noConsent,
      status: 'finished',
      periodStart: '2026-03-12T09:00:00.000Z',
    })
    const withdrawn = await seed(site, 'Patient', { gender: 'male', birthDate: '1975-01-01' })
    const granted = await consent(site, withdrawn, 'permit')
    await consent(site, withdrawn, 'deny', {
      supersedes: granted,
      updatedAt: '2026-02-01T00:00:00.000Z',
    })

    const result = await extractSiteToOpsExtract(pool, site, p)
    const rows = await landing(site)

    expect(result.persons).toBe(1)
    expect(result.withoutConsent).toBe(2)
    expect(result.skipped.superseded).toBe(1)
    expect(result.skipped['free-text']).toBe(1)
    expect(result.skipped['diagnosis-withheld']).toBe(1)
    expect(rows.map((r) => r.entity_type).sort()).toEqual([
      'Encounter',
      'Observation',
      'Patient',
      'Prescription',
    ])
    expect(new Set(rows.map((r) => r.person_key))).toEqual(new Set([p.person(awa)]))
    expect(p.person(awa)).toMatch(/^PSN-[0-9A-Z]{4}(-[0-9A-Z]{4}){5}$/)

    const shift = p.shiftDays(awa)
    expect(shift).toBeGreaterThanOrEqual(1)
    const byType = Object.fromEntries(rows.map((r) => [r.entity_type, r.payload]))
    expect(byType.Patient).toEqual({ gender: 'female', birthYear: 1990 })
    expect(byType.Encounter).toEqual({
      status: 'finished',
      periodStart: shiftedDay('2026-03-10', shift),
      periodEnd: shiftedDay('2026-03-10', shift),
      visitKey: p.visit(visit),
    })
    expect(byType.Observation).toMatchObject({
      value: 62,
      effectiveDate: shiftedDay('2026-03-10', shift),
    })
    expect(byType.Prescription).toEqual({
      status: 'active',
      prescribedDate: shiftedDay('2026-03-10', shift),
      encounterId: visit,
      lines: [{ code: 'AMOX500', durationDays: 7, quantity: 14 }],
    })

    const journal = await pool.query<{ actor_kind: string; action: string }>(
      `SELECT actor_kind, action FROM access_audit WHERE site_id = $1 AND target_type = 'AnalyticsExtract'`,
      [site],
    )
    expect(journal.rows).toEqual([{ actor_kind: 'system', action: 'export' }])

    const text = JSON.stringify(rows.map((r) => r.payload))
    for (const leak of [
      'Traoré',
      'Awa',
      '+223',
      'NINA',
      awa,
      '1990-05-15',
      '2026-03-10',
      'Moussa',
      'matin et soir',
      'repas',
      'U99.0',
      'Consultation',
    ]) {
      expect(text, `landing payload carries "${leak}"`).not.toContain(leak)
    }
  })

  it('leaves out a patient who objected to secondary use, even when the objection sits on a merged duplicate', async () => {
    const site = await seedSite()
    const p = sitePseudonymiser(SECRET, site)
    const consenting = await seed(site, 'Patient', { gender: 'female', birthDate: '1980-01-01' })
    await consent(site, consenting, 'permit')
    const objector = await seed(site, 'Patient', { gender: 'male', birthDate: '1981-01-01' })
    await consent(site, objector, 'permit')
    await consent(site, objector, 'deny', {
      purpose: 'secondary-reuse',
      updatedAt: '2026-02-01T00:00:00.000Z',
    })
    const survivor = await seed(site, 'Patient', { gender: 'female', birthDate: '1982-01-01' })
    await consent(site, survivor, 'permit')
    const duplicate = await seed(
      site,
      'Patient',
      { gender: 'female', birthDate: '1982-01-01', mergedInto: survivor },
      { deleted: true },
    )
    await consent(site, duplicate, 'deny', { purpose: 'secondary-reuse' })

    const result = await extractSiteToOpsExtract(pool, site, p)

    expect(result.persons).toBe(1)
    expect(new Set((await landing(site)).map((r) => r.person_key))).toEqual(
      new Set([p.person(consenting)]),
    )
  })

  it('is a snapshot: a record deleted in care leaves at the next extract', async () => {
    const site = await seedSite()
    const p = sitePseudonymiser(SECRET, site)
    const pid = await seed(site, 'Patient', { gender: 'female', birthDate: '2000-01-01' })
    await consent(site, pid, 'permit')
    const obs = await seed(site, 'Observation', {
      patientId: pid,
      conceptCode: 'taille',
      valueType: 'quantity',
      value: 160,
      status: 'final',
      effectiveDateTime: '2026-01-05T08:00:00.000Z',
    })
    await extractSiteToOpsExtract(pool, site, p)
    expect((await landing(site)).map((r) => r.entity_type).sort()).toEqual(['Observation', 'Patient'])

    await pool.query(`UPDATE entities SET deleted_at = now() WHERE site_id = $1 AND id = $2`, [
      site,
      obs,
    ])
    await extractSiteToOpsExtract(pool, site, p)
    expect((await landing(site)).map((r) => r.entity_type)).toEqual(['Patient'])

    // Deleting the chart must drop its live records too — no orphan landing row.
    await seed(site, 'Observation', {
      patientId: pid,
      conceptCode: 'taille',
      valueType: 'quantity',
      value: 161,
      status: 'final',
      effectiveDateTime: '2026-02-05T08:00:00.000Z',
    })
    await pool.query(`UPDATE entities SET deleted_at = now() WHERE site_id = $1 AND id = $2`, [
      site,
      pid,
    ])
    const result = await extractSiteToOpsExtract(pool, site, p)
    expect(await landing(site)).toEqual([])
    expect(result.persons).toBe(0)
  })

  it('rejoins the identity vault: a Patient stored as the care store splits it keeps its sex and birth year', async () => {
    // Identifying half lives in the vault; entities alone would skip as incomplete.
    const site = await seedSite()
    const p = sitePseudonymiser(SECRET, site)
    const pid = await seed(site, 'Patient', { bloodGroup: 'O', rhesus: '+' })
    await withTenant(pool, site, (client) =>
      upsertPatientIdentity(
        client,
        site,
        pid,
        { family: 'Coulibaly', given: ['Fanta'], gender: 'female', birthDate: '1985-07-02' },
        requireIdentityKeyring(),
      ),
    )
    await consent(site, pid, 'permit')

    const result = await extractSiteToOpsExtract(pool, site, p)

    expect(result.persons).toBe(1)
    expect(result.skipped.incomplete).toBe(0)
    const rows = await landing(site)
    expect(rows.map((r) => [r.entity_type, r.payload])).toEqual([
      ['Patient', { gender: 'female', birthYear: 1985 }],
    ])
    const text = JSON.stringify(rows.map((r) => [r.person_key, r.payload]))
    for (const leak of ['Coulibaly', 'Fanta', '1985-07-02', pid]) {
      expect(text, `landing row carries "${leak}"`).not.toContain(leak)
    }
  })
})

describe('the analytic schema forgets', () => {
  it('drops, at extract time, every person the snapshot no longer holds', async () => {
    const site = await seedSite()
    const p = sitePseudonymiser(SECRET, site)
    const pid = await seed(site, 'Patient', { gender: 'female', birthDate: '2001-01-01' })
    await consent(site, pid, 'permit')
    const s = await seedAnalyticSchema(site, [p.person(pid), 'PSN-WITHDRAWN-OR-DELETED'])

    const result = await extractSiteToOpsExtract(pool, site, p)

    expect(result.personsForgotten).toBe(1)
    const persons = await pool.query<{ person_source_value: string }>(
      `SELECT person_source_value FROM "${s}".person`,
    )
    expect(persons.rows.map((r) => r.person_source_value)).toEqual([p.person(pid)])
    const facts = await pool.query(`SELECT 1 FROM "${s}".observation`)
    expect(facts.rowCount).toBe(1)
  })

  it('an erasure empties the landing rows and the analytic rows in the purging transaction', async () => {
    const site = await seedSite()
    const p = sitePseudonymiser(SECRET, site)
    const pid = await seed(site, 'Patient', { gender: 'female', birthDate: '1999-09-09' })
    const other = await seed(site, 'Patient', { gender: 'male', birthDate: '1988-08-08' })
    await consent(site, pid, 'permit')
    await consent(site, other, 'permit')
    await seed(site, 'Encounter', { patientId: pid, status: 'finished', periodStart: '2026-04-01' })
    await extractSiteToOpsExtract(pool, site, p)
    const s = await seedAnalyticSchema(site, [p.person(pid), p.person(other)])

    // Erasure runs as tenant (no grant on ops_extract) — must still clear landing + analytic rows.
    await withTenant(pool, site, (client) => erasePatientSubject(client, site, pid, new Date()))

    const left = await landing(site)
    expect(left.every((r) => r.person_key === p.person(other))).toBe(true)
    expect(left).toHaveLength(1)
    const persons = await pool.query<{ person_source_value: string }>(
      `SELECT person_source_value FROM "${s}".person`,
    )
    expect(persons.rows.map((r) => r.person_source_value)).toEqual([p.person(other)])
    expect((await pool.query(`SELECT 1 FROM "${s}".observation`)).rowCount).toBe(1)
    expect((await pool.query(`SELECT 1 FROM "${s}".cdm_source`)).rowCount).toBe(1)
  })

  it('an offboarded site leaves no landing row, no analytic schema and no reader role', async () => {
    const site = await seedSite()
    const p = sitePseudonymiser(SECRET, site)
    const pid = await seed(site, 'Patient', { gender: 'female', birthDate: '1995-05-05' })
    await consent(site, pid, 'permit')
    await extractSiteToOpsExtract(pool, site, p)
    const s = await seedAnalyticSchema(site, [p.person(pid)])
    await pool.query(`CREATE ROLE "${s}_reader" NOLOGIN`)
    await pool.query(`GRANT USAGE ON SCHEMA "${s}" TO "${s}_reader"`)
    await pool.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA "${s}" GRANT SELECT ON TABLES TO "${s}_reader"`)

    await pool.query('SELECT ops_extract.forget_site($1)', [site])

    expect(await landing(site)).toEqual([])
    const schema = await pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [s])
    expect(schema.rowCount).toBe(0)
    const role = await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [`${s}_reader`])
    expect(role.rowCount).toBe(0)
  })

  it('names a site schema the way scripts/lib/omop-schema-name.mjs does', async () => {
    // Must match scripts/lib/omop-schema-name.mjs or erasure looks in a schema dbt never filled.
    for (const [site, schema] of [
      ['11111111-1111-4111-8111-111111111111', 'omop_11111111_1111_4111_8111_111111111111'],
      ['Site.A-9', 'omop_site_a_9'],
      ['test-x_9', 'omop_test_x_9'],
      // Longest name that still leaves room for `_reader`.
      ['a'.repeat(51), `omop_${'a'.repeat(51)}`],
      ['a'.repeat(52), null],
    ] as const) {
      expect(await schemaOf(site)).toBe(schema)
    }
  })
})

describe('analytics:extract CLI', () => {
  const cli = join(dirname(fileURLToPath(import.meta.url)), 'loadOpsExtractCli.ts')
  const run = (env: Record<string, string>, args: string[] = []) =>
    spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
      cwd: join(dirname(fileURLToPath(import.meta.url)), '../..'),
      env: { ...process.env, ...env },
      encoding: 'utf8',
    })

  it('refuses a production runtime without --allow-production, before reading anything', () => {
    const r = run({ NODE_ENV: 'production', SITE_ID: 'any-site', OMOP_PSEUDONYM_SECRET: SECRET })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('--allow-production')
  })

  it('refuses without a pseudonym secret instead of using a default key', () => {
    const r = run({ NODE_ENV: 'test', SITE_ID: 'any-site', OMOP_PSEUDONYM_SECRET: '' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('OMOP_PSEUDONYM_SECRET')
  })
})
