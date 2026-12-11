/**
 * Concept resolution: a code is a (system, code) pair — same string in another system/domain must
 * not steal a mapping. Codes are random per run so the shared DB vocabulary cannot answer them.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import type { CdmExport } from '@kenelafia/omop-cdm'
import { NO_MATCHING_CONCEPT } from '@kenelafia/omop-cdm/vocabulary'
import '@kenelafia/config/env/load'
import { createPool, databaseUrl, runMigrations, withTenant } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { resolveCdmConceptIds } from './resolveConcepts.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const SITE = `test-resolve-${randomUUID()}`
const tag = randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()
const X = `X${tag}`
const Y = `Y${tag}`
const Z = `Z${tag}`
const W = `W${tag}`
const V = `V${tag}`
const base = 2_140_000_000 + (parseInt(tag.slice(0, 6), 16) % 7_000_000)
const ID = {
  ccamX: base,
  atcX: base + 1,
  ndcY: base + 2,
  loincY: base + 3,
  ndcZ: base + 4,
  icdZ: base + 5,
  siteW: base + 6,
  globalW: base + 7,
  cimV: base + 8,
}

let pool: pg.Pool

async function concept(id: number, vocabulary: string, code: string, standard: 'S' | null = 'S') {
  await pool.query(
    `INSERT INTO concept (concept_id, concept_name, domain_id, vocabulary_id, concept_class_id,
                          standard_concept, concept_code, valid_start_date, valid_end_date)
     VALUES ($1, $2, 'Observation', $3, 'Test', $5, $4, '1970-01-01', '2099-12-31')`,
    [id, `${vocabulary} ${code}`, vocabulary, code, standard],
  )
}

async function curated(
  system: string,
  code: string,
  targetVocabulary: string,
  targetId: number,
  siteId: string | null = null,
): Promise<void> {
  await pool.query(
    `INSERT INTO concept_mapping (site_id, source_system, source_code, target_vocabulary_id,
                                  target_concept_code, target_concept_id, status, author)
     VALUES ($1, $2, $3, $4, $6, $5, 'validated', 'test')`,
    [siteId, system, code, targetVocabulary, targetId, code],
  )
}

async function crosswalk(system: string, code: string, targetVocabulary: string, targetId: number) {
  await pool.query(
    `INSERT INTO source_to_concept_map (source_code, source_concept_id, source_vocabulary_id,
       target_concept_id, target_vocabulary_id, valid_start_date, valid_end_date)
     VALUES ($1, 0, $2, $3, $4, '1970-01-01', '2099-12-31')`,
    [code, system, targetId, targetVocabulary],
  )
}

function cdm(rows: {
  condition?: string[]
  measurement?: string[]
  drug?: string[]
  procedure?: string[]
}): CdmExport {
  return {
    condition_occurrence: (rows.condition ?? []).map((v) => ({
      condition_source_value: v,
      condition_concept_id: NO_MATCHING_CONCEPT,
    })),
    measurement: (rows.measurement ?? []).map((v) => ({
      measurement_source_value: v,
      measurement_concept_id: NO_MATCHING_CONCEPT,
    })),
    drug_exposure: (rows.drug ?? []).map((v) => ({
      drug_source_value: v,
      drug_concept_id: NO_MATCHING_CONCEPT,
    })),
    observation: [],
    procedure_occurrence: (rows.procedure ?? []).map((v) => ({
      procedure_source_value: v,
      procedure_concept_id: NO_MATCHING_CONCEPT,
    })),
  } as unknown as CdmExport
}

const resolve = (export_: CdmExport) =>
  withTenant(pool, SITE, (client) => resolveCdmConceptIds(client, export_, { siteId: SITE }))

beforeAll(async () => {
  process.env.DATABASE_URL = TEST_DB
  pool = createPool()
  await requireDatabase(pool)
  await runMigrations(pool)
  await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'resolve', 'RSV')`, [SITE])

  await curated('CCAM', X, 'CCAM', ID.ccamX)
  await curated('Kenelafia', X, 'ATC', ID.atcX)
  await crosswalk('NDC', Y, 'NDC', ID.ndcY)
  await crosswalk('Kenelafia', Y, 'LOINC', ID.loincY)
  await concept(ID.ndcZ, 'NDC', Z)
  await concept(ID.icdZ, 'ICD10CM', Z)
  await concept(ID.cimV, 'CIM10', V, null)
  await curated('Kenelafia', W, 'ATC', ID.globalW)
  await curated('Kenelafia', W, 'ATC', ID.siteW, SITE)
})

afterAll(async () => {
  await pool.query(`DELETE FROM concept_mapping WHERE source_code = ANY($1)`, [[X, Y, Z, W, V]])
  await pool.query(`DELETE FROM source_to_concept_map WHERE source_code = ANY($1)`, [[X, Y, Z, W, V]])
  await pool.query(`DELETE FROM concept WHERE concept_code = ANY($1)`, [[X, Y, Z, W, V]])
  await pool.query(`DELETE FROM sites WHERE id = $1`, [SITE])
  await pool.end()
})

describe('resolveCdmConceptIds', () => {
  it('matches a curated mapping on its code system and the domain’s vocabularies', async () => {
    const c = cdm({ drug: [`DRUG|${X}`], procedure: [X], condition: [X] })
    const { resolved } = await resolve(c)
    expect(c.drug_exposure[0].drug_concept_id).toBe(ID.atcX)
    expect(c.procedure_occurrence[0].procedure_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(c.condition_occurrence[0].condition_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(resolved).toBe(1)
  })

  it('matches the crosswalk on its source vocabulary and target vocabulary', async () => {
    const c = cdm({ measurement: [Y], drug: [`DRUG|${Y}`] })
    await resolve(c)
    expect(c.measurement[0].measurement_concept_id).toBe(ID.loincY)
    expect(c.drug_exposure[0].drug_concept_id).toBe(NO_MATCHING_CONCEPT)
  })

  it('finds a code’s own concept in its own vocabulary only, and only a standard one', async () => {
    const c = cdm({ condition: [Z, V], drug: [`DRUG|${Z}`] })
    await resolve(c)
    expect(c.condition_occurrence[0].condition_concept_id).toBe(ID.icdZ)
    // Non-standard concepts are not `*_concept_id` values (OMOP).
    expect(c.condition_occurrence[1].condition_concept_id).toBe(NO_MATCHING_CONCEPT)
    expect(c.drug_exposure[0].drug_concept_id).toBe(NO_MATCHING_CONCEPT)
  })

  it('prefers the site’s override to the global curated row', async () => {
    const c = cdm({ drug: [`VACCINE|${W}`] })
    await resolve(c)
    expect(c.drug_exposure[0].drug_concept_id).toBe(ID.siteW)
  })
})
