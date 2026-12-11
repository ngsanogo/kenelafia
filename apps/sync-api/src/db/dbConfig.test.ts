import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { createPool, databaseUrl } from './db.js'
import { requireDatabase } from '../test/support.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

/** Where our tuning file is mounted in every environment (dev, demo, prod, CI). */
const CONF_PATH = '/etc/postgresql/postgresql.conf'

/**
 * Values the engine must actually be running with — SSOT is
 * infra/postgres/postgresql.conf. This suite reads them back out of a live
 * server rather than parsing that file, because the failure we care about is
 * precisely the one a file cannot show: a config that is never loaded. Drop the
 * volume mount or the `-c config_file=` command from a compose file and Postgres
 * boots happily on stock defaults — green tests, wrong engine.
 */
const EXPECTED: Record<string, string> = {
  // Memory. Sized for the 2 GiB container limit in docker-compose.yml.
  shared_buffers: '512MB',
  effective_cache_size: '1536MB',
  work_mem: '4MB',
  maintenance_work_mem: '128MB',

  // Observability.
  log_min_duration_statement: '500ms',
  log_lock_waits: 'on',
  log_temp_files: '0',
  track_io_timing: 'on',
  shared_preload_libraries: 'pg_stat_statements',

  // Patient-data guard — see the dedicated test below.
  log_parameter_max_length: '0',
}

describe('postgresql.conf is loaded and enforced', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
  })

  afterAll(async () => {
    if (pool) await pool.end()
  })

  it('runs with every value from our config file, and from OUR file', async () => {
    const names = Object.keys(EXPECTED)
    const { rows } = await pool.query<{ name: string; value: string; sourcefile: string | null }>(
      `SELECT name, current_setting(name) AS value, sourcefile
         FROM pg_settings WHERE name = ANY($1) ORDER BY name`,
      [names],
    )
    expect(Object.fromEntries(rows.map((r) => [r.name, r.value]))).toEqual(EXPECTED)
    // A value can be right by coincidence — a stock default that happens to match.
    // The sourcefile is what proves the engine read the file we ship.
    for (const row of rows) {
      expect(row.sourcefile, `${row.name} did not come from ${CONF_PATH}`).toBe(CONF_PATH)
    }
  })

  it('keeps bind parameters out of the logs (patient data)', async () => {
    // The guard that makes slow-query logging safe on health data. Our statement
    // TEXT is harmless (`WHERE site_id = $1`); the PARAMETERS are the patient.
    // PostgreSQL's own default is -1 = log them in full, so enabling
    // log_min_duration_statement without this would write patient names straight
    // into the container logs: at -1 the value appears as `DETAIL: Parameters: $1 = '...'`; at 0
    // it is absent.
    const { rows } = await pool.query<{ value: string }>(
      `SELECT current_setting('log_parameter_max_length') AS value`,
    )
    expect(rows[0]?.value).toBe('0')
  })

  it('exposes pg_stat_statements with the library actually loaded', async () => {
    // CREATE EXTENSION (in 001_schema.sql) succeeds even without the preload; the
    // view only works when the library is really in shared_preload_libraries.
    // Querying it is the only honest proof.
    const { rows } = await pool.query<{ ok: boolean }>(
      'SELECT COUNT(*) >= 0 AS ok FROM pg_stat_statements',
    )
    expect(rows[0]?.ok).toBe(true)
  })
})
