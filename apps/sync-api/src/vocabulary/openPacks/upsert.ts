import type pg from 'pg'
import {
  kenelafiaConceptId,
  OMOP_VALID_END,
  OMOP_VALID_START,
} from '@kenelafia/domain/reference/omopVocabulary'
import type { ParsedConcept } from './parse.js'

export const BATCH = 500

/** Last write wins within a batch — FDA NDC product.txt repeats PRODUCTNDC across listings. */
function dedupeConcepts(rows: readonly ParsedConcept[]): ParsedConcept[] {
  const map = new Map<string, ParsedConcept>()
  for (const r of rows) map.set(`${r.vocabulary_id}\t${r.concept_code}`, r)
  return [...map.values()]
}

/**
 * Upsert by (vocabulary_id, concept_code) — the OMOP natural key.
 * New rows take the next kenelafia_concept_id_seq value (≥ 2.1e9) so large packs
 * do not lose codes to FNV birthday collisions on the 2e9..2.1e9 hash band.
 * Existing Kenelafia-hash or Athena ids are kept.
 */
export async function upsertConcepts(
  client: pg.PoolClient,
  rows: readonly ParsedConcept[],
): Promise<number> {
  if (rows.length === 0) return 0
  let n = 0
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = dedupeConcepts(rows.slice(i, i + BATCH))
    if (chunk.length === 0) continue
    const names = chunk.map((r) => r.concept_name)
    const domains = chunk.map((r) => r.domain_id)
    const vocabs = chunk.map((r) => r.vocabulary_id)
    const classes = chunk.map((r) => r.concept_class_id)
    const standards = chunk.map((r) => r.standard_concept)
    const codes = chunk.map((r) => r.concept_code)
    const starts = chunk.map(() => OMOP_VALID_START)
    const ends = chunk.map(() => OMOP_VALID_END)
    const invalids = chunk.map((r) => r.invalid_reason)
    // Prefer an existing id; else a stable hash for the first insert attempt; the
    // INSERT below falls back to nextval when the hash would collide on PK.
    const hashIds = chunk.map((r) => kenelafiaConceptId(r.vocabulary_id, r.concept_code))
    await client.query(
      `WITH incoming AS (
         SELECT * FROM UNNEST(
           $1::int[], $2::text[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::text[], $8::date[], $9::date[], $10::text[]
         ) AS t(
           hash_id, concept_name, domain_id, vocabulary_id, concept_class_id,
           standard_concept, concept_code, valid_start_date, valid_end_date, invalid_reason
         )
       ),
       resolved AS (
         SELECT
           COALESCE(
             existing.concept_id,
             CASE
               WHEN hash_taken.concept_id IS NULL
                    AND row_number() OVER (
                      PARTITION BY incoming.hash_id
                      ORDER BY incoming.concept_code
                    ) = 1
                 THEN incoming.hash_id
               ELSE nextval('kenelafia_concept_id_seq')::int
             END
           ) AS concept_id,
           incoming.concept_name,
           incoming.domain_id,
           incoming.vocabulary_id,
           incoming.concept_class_id,
           incoming.standard_concept,
           incoming.concept_code,
           incoming.valid_start_date,
           incoming.valid_end_date,
           incoming.invalid_reason
         FROM incoming
         LEFT JOIN concept AS existing
           ON existing.vocabulary_id = incoming.vocabulary_id
          AND existing.concept_code = incoming.concept_code
         LEFT JOIN concept AS hash_taken
           ON hash_taken.concept_id = incoming.hash_id
          AND NOT (
            hash_taken.vocabulary_id = incoming.vocabulary_id
            AND hash_taken.concept_code = incoming.concept_code
          )
       )
       INSERT INTO concept (
         concept_id, concept_name, domain_id, vocabulary_id, concept_class_id,
         standard_concept, concept_code, valid_start_date, valid_end_date, invalid_reason
       )
       SELECT
         concept_id, concept_name, domain_id, vocabulary_id, concept_class_id,
         standard_concept, concept_code, valid_start_date, valid_end_date, invalid_reason
       FROM resolved
       ON CONFLICT (vocabulary_id, concept_code) DO UPDATE SET
         concept_name = EXCLUDED.concept_name,
         domain_id = EXCLUDED.domain_id,
         concept_class_id = EXCLUDED.concept_class_id,
         standard_concept = EXCLUDED.standard_concept,
         valid_start_date = EXCLUDED.valid_start_date,
         valid_end_date = EXCLUDED.valid_end_date,
         invalid_reason = EXCLUDED.invalid_reason`,
      [hashIds, names, domains, vocabs, classes, standards, codes, starts, ends, invalids],
    )
    n += chunk.length
  }
  return n
}

export async function ensureVocabularyMeta(
  client: pg.PoolClient,
  vocabularyId: string,
  vocabularyName: string,
  reference: string,
  version: string,
): Promise<void> {
  await client.query(
    `INSERT INTO vocabulary (
       vocabulary_id, vocabulary_name, vocabulary_reference, vocabulary_version, vocabulary_concept_id
     ) VALUES ($1, $2, $3, $4, 0)
     ON CONFLICT (vocabulary_id) DO UPDATE SET
       vocabulary_name = EXCLUDED.vocabulary_name,
       vocabulary_reference = EXCLUDED.vocabulary_reference,
       vocabulary_version = EXCLUDED.vocabulary_version`,
    [vocabularyId, vocabularyName, reference, version],
  )
}

export async function ensureConceptClasses(
  client: pg.PoolClient,
  classIds: readonly string[],
): Promise<void> {
  for (const id of classIds) {
    await client.query(
      `INSERT INTO concept_class (concept_class_id, concept_class_name, concept_class_concept_id)
       VALUES ($1, $2, 0)
       ON CONFLICT (concept_class_id) DO NOTHING`,
      [id, id],
    )
  }
}

export async function recordPack(
  client: pg.PoolClient,
  packId: string,
  vocabularyIds: string[],
  sourceUri: string,
  sourceVersion: string,
  conceptCount: number,
  notes: string,
): Promise<void> {
  await client.query(
    `INSERT INTO vocabulary_pack (
       pack_id, vocabulary_ids, source_uri, source_version, concept_count, notes
     ) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (pack_id) DO UPDATE SET
       vocabulary_ids = EXCLUDED.vocabulary_ids,
       source_uri = EXCLUDED.source_uri,
       source_version = EXCLUDED.source_version,
       loaded_at = now(),
       concept_count = EXCLUDED.concept_count,
       notes = EXCLUDED.notes`,
    [packId, vocabularyIds, sourceUri, sourceVersion, conceptCount, notes],
  )
}
