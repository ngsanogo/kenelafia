/**
 * Idempotent load of the OMOP vocabulary catalogue subset from `@kenelafia/domain`.
 * Open packs are loaded separately via `loadOpenVocabularyPacks` — never inside
 * migrate's catalogue transaction (too large; deadlocks a live sync-api).
 */
import type pg from 'pg'
import { omopVocabularySeed } from '@kenelafia/domain/reference/omopVocabulary'

export async function seedOmopVocabulary(client: pg.PoolClient): Promise<void> {
  const seed = omopVocabularySeed()

  for (const v of seed.vocabularies) {
    await client.query(
      `INSERT INTO vocabulary (
         vocabulary_id, vocabulary_name, vocabulary_reference, vocabulary_version, vocabulary_concept_id
       ) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (vocabulary_id) DO UPDATE SET
         vocabulary_name = EXCLUDED.vocabulary_name,
         vocabulary_reference = EXCLUDED.vocabulary_reference,
         vocabulary_version = EXCLUDED.vocabulary_version,
         vocabulary_concept_id = EXCLUDED.vocabulary_concept_id`,
      [
        v.vocabulary_id,
        v.vocabulary_name,
        v.vocabulary_reference,
        v.vocabulary_version,
        v.vocabulary_concept_id,
      ],
    )
  }

  for (const d of seed.domains) {
    await client.query(
      `INSERT INTO domain (domain_id, domain_name, domain_concept_id) VALUES ($1, $2, $3)
       ON CONFLICT (domain_id) DO UPDATE SET
         domain_name = EXCLUDED.domain_name,
         domain_concept_id = EXCLUDED.domain_concept_id`,
      [d.domain_id, d.domain_name, d.domain_concept_id],
    )
  }

  for (const c of seed.conceptClasses) {
    await client.query(
      `INSERT INTO concept_class (concept_class_id, concept_class_name, concept_class_concept_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (concept_class_id) DO UPDATE SET
         concept_class_name = EXCLUDED.concept_class_name,
         concept_class_concept_id = EXCLUDED.concept_class_concept_id`,
      [c.concept_class_id, c.concept_class_name, c.concept_class_concept_id],
    )
  }

  for (const c of seed.concepts) {
    await client.query(
      `INSERT INTO concept (
         concept_id, concept_name, domain_id, vocabulary_id, concept_class_id,
         standard_concept, concept_code, valid_start_date, valid_end_date, invalid_reason
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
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
        c.concept_id,
        c.concept_name,
        c.domain_id,
        c.vocabulary_id,
        c.concept_class_id,
        c.standard_concept,
        c.concept_code,
        c.valid_start_date,
        c.valid_end_date,
        c.invalid_reason,
      ],
    )
  }

  for (const m of seed.maps) {
    await client.query(
      `INSERT INTO source_to_concept_map (
         source_code, source_concept_id, source_vocabulary_id, source_code_description,
         target_concept_id, target_vocabulary_id, valid_start_date, valid_end_date, invalid_reason
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (source_vocabulary_id, source_code, target_vocabulary_id) DO UPDATE SET
         source_concept_id = EXCLUDED.source_concept_id,
         source_code_description = EXCLUDED.source_code_description,
         target_concept_id = EXCLUDED.target_concept_id,
         valid_start_date = EXCLUDED.valid_start_date,
         valid_end_date = EXCLUDED.valid_end_date,
         invalid_reason = EXCLUDED.invalid_reason`,
      [
        m.source_code,
        m.source_concept_id,
        m.source_vocabulary_id,
        m.source_code_description,
        m.target_concept_id,
        m.target_vocabulary_id,
        m.valid_start_date,
        m.valid_end_date,
        m.invalid_reason,
      ],
    )
  }
}
