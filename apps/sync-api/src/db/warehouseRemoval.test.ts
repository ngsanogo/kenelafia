/**
 * Migration 016 (ADR 0019): a database that ran the analytic warehouse loses all of it. The
 * pseudonymised `omop_<site>` schemas and their reader roles go first: once the landing zone and its
 * purge trigger are gone, nothing would erase a person from them any more.
 *
 * The suite's own database already holds 016, so this one builds a database of its own at 015, under
 * the harness's name shape: the run's teardown drops it with the run's other databases. A drop here
 * waits for a checkpoint, which under the whole suite's load can take longer than a hook may.
 */
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { databaseUrl, runMigrations } from './db.js'
import { requireDatabase } from '../test/support.js'

const REMOVAL = '016_analytic_warehouse_removed.sql'
const SHIPPED = fileURLToPath(new URL('../../migrations/', import.meta.url))

function withDatabase(url: string, name: string): string {
  const target = new URL(url)
  target.pathname = `/${name}`
  return target.toString()
}

describe(`${REMOVAL}`, () => {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
  const harness = process.env.KENELAFIA_TEST_DB_PREFIX
  const name = `${harness ?? 'kenelafia_warehouse'}_f${randomBytes(4).toString('hex')}_test`
  const site = randomUUID()
  let admin: pg.Client
  let pool: pg.Pool
  let before: string
  let reader: string

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: withDatabase(url, 'postgres') })
    await admin.connect()
    await admin.query(`CREATE DATABASE "${name}"`)
    pool = new pg.Pool({ connectionString: withDatabase(url, name), max: 2 })
    await requireDatabase(pool)
    before = mkdtempSync(join(tmpdir(), 'kenelafia-migrations-'))
    for (const file of readdirSync(SHIPPED).filter((f) => f.endsWith('.sql') && f < REMOVAL)) {
      copyFileSync(join(SHIPPED, file), join(before, file))
    }
    await runMigrations(pool, before)
  }, 120_000)

  afterAll(async () => {
    await pool?.end()
    if (before) rmSync(before, { recursive: true, force: true })
    if (admin) {
      if (reader) await admin.query(`DROP ROLE IF EXISTS "${reader}"`)
      if (!harness) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      await admin.end()
    }
  }, 120_000)

  it('drops each analytic schema and its reader role, then the landing zone and its trigger', async () => {
    await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, 'warehouse', 'WHS')`, [site])
    await pool.query(
      `INSERT INTO ops_extract.entities (site_id, entity_type, entity_id, person_key, payload)
       VALUES ($1, 'Patient', $2, 'PSN-WAREHOUSE', '{}')`,
      [site, randomUUID()],
    )
    const { rows } = await pool.query<{ s: string }>('SELECT ops_extract.omop_schema_name($1) AS s', [
      site,
    ])
    const schema = rows[0].s
    reader = `${schema}_reader`
    await pool.query(`CREATE SCHEMA "${schema}"`)
    await pool.query(`CREATE TABLE "${schema}".person (person_id int, person_source_value text)`)
    await pool.query(`INSERT INTO "${schema}".person VALUES (1, 'PSN-WAREHOUSE')`)
    await pool.query(`CREATE ROLE "${reader}" NOLOGIN`)
    await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${reader}"`)
    await pool.query(`GRANT SELECT ON "${schema}".person TO "${reader}"`)

    await runMigrations(pool, SHIPPED)

    const left = await pool.query<{ nspname: string }>(
      'SELECT nspname FROM pg_namespace WHERE nspname = ANY($1)',
      [[schema, 'ops_extract']],
    )
    expect(left.rows, 'no warehouse schema may outlive 016').toEqual([])
    const role = await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [reader])
    expect(role.rowCount, 'the reader role goes with its schema').toBe(0)
    const trigger = await pool.query(
      "SELECT 1 FROM pg_trigger WHERE tgrelid = 'entity_purges'::regclass AND tgname = 'ops_extract_forget_purged'",
    )
    expect(trigger.rowCount).toBe(0)
    const site16 = await pool.query('SELECT 1 FROM sites WHERE id = $1', [site])
    expect(site16.rowCount, 'the care store is not touched').toBe(1)
  })
})
