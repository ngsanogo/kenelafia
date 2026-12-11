#!/usr/bin/env node
/**
 * Upsert curated source → OMOP concept mapping (no PHI). Without --concept-id, looks up concept or stores null.
 */
import pg from './lib/pg.mjs'

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0) return undefined
  return process.argv[i + 1]
}

const databaseUrl = process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL
const sourceSystem = arg('source-system')
const sourceCode = arg('source-code')
const targetVocabulary = arg('target-vocabulary')
const targetCode = arg('target-code')
const status = arg('status') ?? 'proposed'
const author = arg('author') ?? process.env.USER ?? 'unknown'
const siteId = arg('site-id') ?? null
const sourceDisplay = arg('source-display') ?? null
const notes = arg('notes') ?? null
let conceptId = arg('concept-id')

if (!databaseUrl || !sourceSystem || !sourceCode || !targetVocabulary || !targetCode) {
  process.stderr.write(
    'Required: DATABASE_URL, --source-system, --source-code, --target-vocabulary, --target-code\n',
  )
  process.exit(1)
}
if (!['validated', 'proposed', 'todo'].includes(status)) {
  process.stderr.write('--status must be validated|proposed|todo\n')
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: databaseUrl })
const client = await pool.connect()
try {
  if (conceptId == null) {
    const found = await client.query(
      `SELECT concept_id FROM concept
        WHERE vocabulary_id = $1 AND concept_code = $2 AND invalid_reason IS NULL
        ORDER BY CASE WHEN standard_concept = 'S' THEN 0 ELSE 1 END, concept_id
        LIMIT 1`,
      [targetVocabulary, targetCode],
    )
    conceptId = found.rows[0]?.concept_id ?? null
  } else {
    conceptId = Number(conceptId)
    if (!Number.isFinite(conceptId)) {
      process.stderr.write('--concept-id must be an integer\n')
      process.exit(1)
    }
  }

  if (siteId) {
    await client.query(`SELECT set_config('app.current_site', $1, true)`, [siteId])
  }

  const upd = await client.query(
    `UPDATE concept_mapping SET
       source_display = COALESCE($4, source_display),
       target_concept_code = $6,
       target_concept_id = $7,
       status = $8,
       author = $9,
       notes = COALESCE($10, notes),
       updated_at = now()
     WHERE source_system = $2 AND source_code = $3 AND target_vocabulary_id = $5
       AND (($1::text IS NULL AND site_id IS NULL) OR site_id = $1)
     RETURNING id`,
    [
      siteId,
      sourceSystem,
      sourceCode,
      sourceDisplay,
      targetVocabulary,
      targetCode,
      conceptId,
      status,
      author,
      notes,
    ],
  )

  if (upd.rowCount === 0) {
    await client.query(
      `INSERT INTO concept_mapping (
         site_id, source_system, source_code, source_display,
         target_vocabulary_id, target_concept_code, target_concept_id,
         status, author, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        siteId,
        sourceSystem,
        sourceCode,
        sourceDisplay,
        targetVocabulary,
        targetCode,
        conceptId,
        status,
        author,
        notes,
      ],
    )
  }

  process.stdout.write(
    JSON.stringify(
      {
        sourceSystem,
        sourceCode,
        targetVocabulary,
        targetCode,
        conceptId: conceptId ?? 0,
        status,
        siteId,
      },
      null,
      2,
    ) + '\n',
  )
} finally {
  client.release()
  await pool.end()
}
