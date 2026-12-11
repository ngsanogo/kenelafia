#!/usr/bin/env node
/**
 * Load open (and optional Athena) vocabulary packs into PostgreSQL.
 * Requires DATABASE_URL. Runs migrations (catalogue seed) first, then packs.
 */
import { loadRootEnv } from '@kenelafia/config/env'
import { createPool, runMigrations, VOCABULARY_PACK_ADVISORY_LOCK } from '../db/db.js'
import { fetchOpenVocabularyPacks, loadOpenVocabularyPacks, vocabularyPackDir } from './openPacks.js'

loadRootEnv()

const fetchFirst = process.argv.includes('--fetch')
const dir = vocabularyPackDir()

if (fetchFirst) {
  process.stdout.write(`Fetching packs into ${dir} …\n`)
  await fetchOpenVocabularyPacks(dir)
}

const pool = createPool()
try {
  await runMigrations(pool)
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [VOCABULARY_PACK_ADVISORY_LOCK])
    try {
      const result = await loadOpenVocabularyPacks(client, dir, 'all')
      process.stdout.write(
        `Loaded ICD10CM=${result.icd10cm} ICD10PCS=${result.icd10pcs} HCPCS=${result.hcpcs} NDC=${result.ndc} CVX=${result.cvx} Athena=${result.athena}` +
          (result.skipped.length ? ` (skipped: ${result.skipped.join(', ')})` : '') +
          '\n',
      )
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [VOCABULARY_PACK_ADVISORY_LOCK])
    }
  } finally {
    client.release()
  }

  const { rows } = await pool.query<{ vocabulary_id: string; n: string }>(
    `SELECT vocabulary_id, count(*)::text AS n FROM concept GROUP BY 1 ORDER BY count(*) DESC`,
  )
  for (const r of rows) process.stdout.write(`  ${r.vocabulary_id}: ${r.n}\n`)
} finally {
  await pool.end()
}
