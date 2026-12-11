import { createReadStream, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import type pg from 'pg'
import { OMOP_VALID_END, OMOP_VALID_START } from '@kenelafia/domain/reference/omopVocabulary'
import { findHcpcsAnwebFile, OPEN_PACKS, vocabularyPackDir } from './fetch.js'
import {
  parseCvxLine,
  parseHcpcsAnwebLine,
  parseIcd10CmOrderLine,
  parseIcd10PcsLine,
  parseNdcProductLine,
  type ParsedConcept,
} from './parse.js'
import {
  BATCH,
  ensureConceptClasses,
  ensureVocabularyMeta,
  recordPack,
  upsertConcepts,
} from './upsert.js'

async function* readParsedLines(
  path: string,
  parse: (line: string) => ParsedConcept | null,
  encoding: BufferEncoding = 'utf8',
): AsyncGenerator<ParsedConcept> {
  const rl = createInterface({
    input: createReadStream(path, { encoding }),
    crlfDelay: Infinity,
  })
  for await (const line of rl) {
    const row = parse(line)
    if (row) yield row
  }
}

/** FDA product.txt needs the header row so column order can drift safely. */
async function* readNdcProductLines(path: string): AsyncGenerator<ParsedConcept> {
  const rl = createInterface({
    input: createReadStream(path, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  })
  let header: string[] | null = null
  for await (const line of rl) {
    if (!header) {
      header = line
        .replace(/^\uFEFF/, '')
        .replace(/\r$/, '')
        .split('\t')
      continue
    }
    const row = parseNdcProductLine(line, header)
    if (row) yield row
  }
}

async function loadIcd10CmPack(client: pg.PoolClient, orderPath: string): Promise<number> {
  await ensureVocabularyMeta(
    client,
    OPEN_PACKS.icd10cm.vocabularyId,
    OPEN_PACKS.icd10cm.vocabularyName,
    OPEN_PACKS.icd10cm.sourceUri,
    OPEN_PACKS.icd10cm.sourceVersion,
  )
  await ensureConceptClasses(client, ['ICD10 code', 'ICD10 Hierarchy'])
  const batch: ParsedConcept[] = []
  let total = 0
  for await (const row of readParsedLines(orderPath, parseIcd10CmOrderLine)) {
    batch.push(row)
    if (batch.length >= BATCH) {
      total += await upsertConcepts(client, batch)
      batch.length = 0
    }
  }
  total += await upsertConcepts(client, batch)
  await recordPack(
    client,
    OPEN_PACKS.icd10cm.packId,
    [OPEN_PACKS.icd10cm.vocabularyId],
    OPEN_PACKS.icd10cm.sourceUri,
    OPEN_PACKS.icd10cm.sourceVersion,
    total,
    'ICD-10-CM order file (CDC/NCHS), fetched by the operator. Kenelafia concept_id ≥ 2e9 until an Athena pack remaps.',
  )
  return total
}

async function loadIcd10PcsPack(client: pg.PoolClient, codesPath: string): Promise<number> {
  await ensureVocabularyMeta(
    client,
    OPEN_PACKS.icd10pcs.vocabularyId,
    OPEN_PACKS.icd10pcs.vocabularyName,
    OPEN_PACKS.icd10pcs.sourceUri,
    OPEN_PACKS.icd10pcs.sourceVersion,
  )
  await ensureConceptClasses(client, ['ICD10PCS'])
  const batch: ParsedConcept[] = []
  let total = 0
  for await (const row of readParsedLines(codesPath, parseIcd10PcsLine)) {
    batch.push(row)
    if (batch.length >= BATCH) {
      total += await upsertConcepts(client, batch)
      batch.length = 0
    }
  }
  total += await upsertConcepts(client, batch)
  await recordPack(
    client,
    OPEN_PACKS.icd10pcs.packId,
    [OPEN_PACKS.icd10pcs.vocabularyId],
    OPEN_PACKS.icd10pcs.sourceUri,
    OPEN_PACKS.icd10pcs.sourceVersion,
    total,
    'ICD-10-PCS codes file (CMS), fetched by the operator. Kenelafia concept_id ≥ 2e9 until an Athena pack remaps.',
  )
  return total
}

async function loadHcpcsPack(client: pg.PoolClient, anwebPath: string): Promise<number> {
  await ensureVocabularyMeta(
    client,
    OPEN_PACKS.hcpcs.vocabularyId,
    OPEN_PACKS.hcpcs.vocabularyName,
    OPEN_PACKS.hcpcs.sourceUri,
    OPEN_PACKS.hcpcs.sourceVersion,
  )
  await ensureConceptClasses(client, ['HCPCS', 'HCPCS Modifier'])
  const batch: ParsedConcept[] = []
  let total = 0
  // CMS ANWEB files are typically windows-1252 / latin1.
  for await (const row of readParsedLines(anwebPath, parseHcpcsAnwebLine, 'latin1')) {
    batch.push(row)
    if (batch.length >= BATCH) {
      total += await upsertConcepts(client, batch)
      batch.length = 0
    }
  }
  total += await upsertConcepts(client, batch)
  await recordPack(
    client,
    OPEN_PACKS.hcpcs.packId,
    [OPEN_PACKS.hcpcs.vocabularyId],
    OPEN_PACKS.hcpcs.sourceUri,
    OPEN_PACKS.hcpcs.sourceVersion,
    total,
    'CMS HCPCS Level II alphanumeric file. CPT (numeric) rows skipped — AMA copyright. CDT (D) rows skipped — ADA copyright.',
  )
  return total
}

async function loadNdcPack(client: pg.PoolClient, productPath: string): Promise<number> {
  await ensureVocabularyMeta(
    client,
    OPEN_PACKS.ndc.vocabularyId,
    OPEN_PACKS.ndc.vocabularyName,
    OPEN_PACKS.ndc.sourceUri,
    OPEN_PACKS.ndc.sourceVersion,
  )
  await ensureConceptClasses(client, ['NDC Product'])
  // FDA lists the same PRODUCTNDC on multiple rows (forms / packages). Keep last name.
  const byCode = new Map<string, ParsedConcept>()
  for await (const row of readNdcProductLines(productPath)) {
    byCode.set(row.concept_code, row)
  }
  const all = [...byCode.values()]
  let total = 0
  for (let i = 0; i < all.length; i += BATCH) {
    total += await upsertConcepts(client, all.slice(i, i + BATCH))
  }
  await recordPack(
    client,
    OPEN_PACKS.ndc.packId,
    [OPEN_PACKS.ndc.vocabularyId],
    OPEN_PACKS.ndc.sourceUri,
    OPEN_PACKS.ndc.sourceVersion,
    total,
    'FDA NDC product.txt (public). PRODUCTNDC dashed codes; excluded listings keep invalid_reason D.',
  )
  return total
}

async function loadCvxPack(client: pg.PoolClient, cvxPath: string): Promise<number> {
  await ensureVocabularyMeta(
    client,
    OPEN_PACKS.cvx.vocabularyId,
    OPEN_PACKS.cvx.vocabularyName,
    OPEN_PACKS.cvx.sourceUri,
    OPEN_PACKS.cvx.sourceVersion,
  )
  await ensureConceptClasses(client, ['CVX'])
  const batch: ParsedConcept[] = []
  let total = 0
  for await (const row of readParsedLines(cvxPath, parseCvxLine)) {
    batch.push(row)
    if (batch.length >= BATCH) {
      total += await upsertConcepts(client, batch)
      batch.length = 0
    }
  }
  total += await upsertConcepts(client, batch)
  await recordPack(
    client,
    OPEN_PACKS.cvx.packId,
    [OPEN_PACKS.cvx.vocabularyId],
    OPEN_PACKS.cvx.sourceUri,
    OPEN_PACKS.cvx.sourceVersion,
    total,
    'CDC CVX flat file (public domain). Complements the catalogue CVX subset.',
  )
  return total
}

/**
 * Load Athena vocabulary CSVs from a directory (CONCEPT.csv, VOCABULARY.csv, …).
 * Operator-supplied: never committed. Refuse if SNOMED rows appear in VOCABULARY.csv.
 */
async function loadAthenaDirectory(
  client: pg.PoolClient,
  athenaDir: string,
): Promise<{ concepts: number; refused?: string }> {
  const vocabCsv = join(athenaDir, 'VOCABULARY.csv')
  const conceptCsv = join(athenaDir, 'CONCEPT.csv')
  if (!existsSync(conceptCsv)) {
    return { concepts: 0, refused: 'CONCEPT.csv missing' }
  }
  if (existsSync(vocabCsv)) {
    const rl = createInterface({ input: createReadStream(vocabCsv, { encoding: 'utf8' }) })
    for await (const line of rl) {
      if (/\bSNOMED\b/i.test(line) && !line.startsWith('vocabulary_id')) {
        return {
          concepts: 0,
          refused: 'Athena bundle includes SNOMED CT — refused. Re-download without SNOMED.',
        }
      }
    }
  }

  // Stream CONCEPT.csv (tab-separated Athena export). Collect vocabulary ids first so we can
  // drop Kenelafia-range placeholders (≥ 2e9) that would collide on (vocabulary_id, concept_code).
  const vocabulariesSeen = new Set<string>()
  {
    const scan = createInterface({ input: createReadStream(conceptCsv, { encoding: 'utf8' }) })
    let header: string[] | null = null
    for await (const line of scan) {
      if (!header) {
        header = line.split('\t').map((h) => h.trim())
        continue
      }
      const cols = line.split('\t')
      const idx = header.indexOf('vocabulary_id')
      const vocabularyId = (idx >= 0 ? cols[idx] : '')?.trim() ?? ''
      if (!vocabularyId || vocabularyId.toUpperCase().includes('SNOMED')) continue
      if (vocabularyId !== 'Kenelafia') vocabulariesSeen.add(vocabularyId)
    }
  }
  if (vocabulariesSeen.size > 0) {
    await client.query(
      `DELETE FROM concept
        WHERE concept_id >= 2000000000
          AND vocabulary_id = ANY($1::text[])`,
      [[...vocabulariesSeen]],
    )
  }

  let total = 0
  const batch: Array<{
    concept_id: number
    concept_name: string
    domain_id: string
    vocabulary_id: string
    concept_class_id: string
    standard_concept: string | null
    concept_code: string
    valid_start_date: string
    valid_end_date: string
    invalid_reason: string | null
  }> = []

  const flush = async () => {
    if (batch.length === 0) return
    const chunk = batch.splice(0, batch.length)
    await client.query(
      `INSERT INTO concept (
         concept_id, concept_name, domain_id, vocabulary_id, concept_class_id,
         standard_concept, concept_code, valid_start_date, valid_end_date, invalid_reason
       )
       SELECT * FROM UNNEST(
         $1::int[], $2::text[], $3::text[], $4::text[], $5::text[],
         $6::text[], $7::text[], $8::date[], $9::date[], $10::text[]
       )
       ON CONFLICT (concept_id) DO UPDATE SET
         concept_name = EXCLUDED.concept_name,
         domain_id = EXCLUDED.domain_id,
         vocabulary_id = EXCLUDED.vocabulary_id,
         concept_class_id = EXCLUDED.concept_class_id,
         standard_concept = EXCLUDED.standard_concept,
         concept_code = EXCLUDED.concept_code,
         valid_start_date = EXCLUDED.valid_start_date,
         valid_end_date = EXCLUDED.valid_end_date,
         invalid_reason = EXCLUDED.invalid_reason`,
      [
        chunk.map((r) => r.concept_id),
        chunk.map((r) => r.concept_name),
        chunk.map((r) => r.domain_id),
        chunk.map((r) => r.vocabulary_id),
        chunk.map((r) => r.concept_class_id),
        chunk.map((r) => r.standard_concept),
        chunk.map((r) => r.concept_code),
        chunk.map((r) => r.valid_start_date),
        chunk.map((r) => r.valid_end_date),
        chunk.map((r) => r.invalid_reason),
      ],
    )
    total += chunk.length
  }

  const rl = createInterface({ input: createReadStream(conceptCsv, { encoding: 'utf8' }) })
  let header: string[] | null = null
  for await (const line of rl) {
    if (!header) {
      header = line.split('\t').map((h) => h.trim())
      continue
    }
    const cols = line.split('\t')
    const get = (name: string) => cols[header!.indexOf(name)]?.trim() ?? ''
    const vocabularyId = get('vocabulary_id')
    if (vocabularyId.toUpperCase().includes('SNOMED')) continue
    const conceptId = Number(get('concept_id'))
    if (!Number.isFinite(conceptId)) continue
    const sc = get('standard_concept')
    batch.push({
      concept_id: conceptId,
      concept_name: (get('concept_name') || get('concept_code')).slice(0, 255),
      domain_id: get('domain_id') || 'Observation',
      vocabulary_id: vocabularyId || 'None',
      concept_class_id: get('concept_class_id') || 'Undefined',
      standard_concept: sc === 'S' || sc === 'C' ? sc : null,
      concept_code: get('concept_code') || String(conceptId),
      valid_start_date: get('valid_start_date') || OMOP_VALID_START,
      valid_end_date: get('valid_end_date') || OMOP_VALID_END,
      invalid_reason: get('invalid_reason') || null,
    })
    if (batch.length >= BATCH) await flush()
  }
  await flush()

  await recordPack(
    client,
    'athena-operator',
    ['Athena'],
    athenaDir,
    'operator-supplied',
    total,
    'Athena CSV bundle loaded by the operator (SNOMED rows skipped / refused).',
  )
  return { concepts: total }
}

export async function loadOpenVocabularyPacks(
  client: pg.PoolClient,
  dir = vocabularyPackDir(),
  /** `missing`: ledger skips unchanged packs (boot). `all`: reload present files (`vocabulary:load`). */
  mode: 'missing' | 'all' = 'missing',
): Promise<{
  icd10cm: number
  icd10pcs: number
  hcpcs: number
  ndc: number
  cvx: number
  athena: number
  skipped: string[]
}> {
  const skipped: string[] = []
  let icd10cm = 0
  let icd10pcs = 0
  let hcpcs = 0
  let ndc = 0
  let cvx = 0
  let athena = 0

  const ledger = await client.query<{ pack_id: string; source_version: string }>(
    'SELECT pack_id, source_version FROM vocabulary_pack',
  )
  const held = new Map(ledger.rows.map((r) => [r.pack_id, r.source_version]))
  const alreadyHeld = (pack: { packId: string; sourceVersion: string }): boolean =>
    mode === 'missing' && held.get(pack.packId) === pack.sourceVersion

  const icdPath = join(dir, 'icd10cm', OPEN_PACKS.icd10cm.orderFileName)
  const pcsPath = join(dir, 'icd10pcs', OPEN_PACKS.icd10pcs.codesFileName)
  const hcpcsPath = findHcpcsAnwebFile(join(dir, 'hcpcs'))
  const ndcPath = join(dir, 'ndc', OPEN_PACKS.ndc.productFileName)
  const cvxPath = join(dir, OPEN_PACKS.cvx.fileName)
  const athenaDir = join(dir, 'athena')

  if (alreadyHeld(OPEN_PACKS.icd10cm)) skipped.push('icd10cm:loaded')
  else if (existsSync(icdPath)) icd10cm = await loadIcd10CmPack(client, icdPath)
  else skipped.push('icd10cm')

  if (alreadyHeld(OPEN_PACKS.icd10pcs)) skipped.push('icd10pcs:loaded')
  else if (existsSync(pcsPath)) icd10pcs = await loadIcd10PcsPack(client, pcsPath)
  else skipped.push('icd10pcs')

  if (alreadyHeld(OPEN_PACKS.hcpcs)) skipped.push('hcpcs:loaded')
  else if (hcpcsPath) hcpcs = await loadHcpcsPack(client, hcpcsPath)
  else skipped.push('hcpcs')

  if (alreadyHeld(OPEN_PACKS.ndc)) skipped.push('ndc:loaded')
  else if (existsSync(ndcPath)) ndc = await loadNdcPack(client, ndcPath)
  else skipped.push('ndc')

  if (alreadyHeld(OPEN_PACKS.cvx)) skipped.push('cvx:loaded')
  else if (existsSync(cvxPath)) cvx = await loadCvxPack(client, cvxPath)
  else skipped.push('cvx')

  if (alreadyHeld({ packId: 'athena-operator', sourceVersion: 'operator-supplied' })) {
    skipped.push('athena:loaded')
  } else if (existsSync(join(athenaDir, 'CONCEPT.csv'))) {
    const result = await loadAthenaDirectory(client, athenaDir)
    if (result.refused) skipped.push(`athena:${result.refused}`)
    else athena = result.concepts
  }

  return { icd10cm, icd10pcs, hcpcs, ndc, cvx, athena, skipped }
}
