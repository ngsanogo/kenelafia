import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import {
  MIGRATION_ADVISORY_LOCK,
  beginMigrationSession,
  createPool,
  databaseUrl,
  runMigrations,
} from './db.js'
import { requireDatabase } from '../test/support.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('databaseUrl', () => {
  it('refuses to guess, and names no credential', () => {
    const previous = process.env.DATABASE_URL
    delete process.env.DATABASE_URL
    try {
      let thrown: unknown
      try {
        databaseUrl()
      } catch (err) {
        thrown = err
      }
      expect(thrown).toBeInstanceOf(Error)
      expect(String(thrown)).toMatch(/DATABASE_URL must be set\. Refusing to guess\./)
      expect(String(thrown)).not.toMatch(/postgres:\/\//)
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = previous
    }
  })
})

describe('runMigrations', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
  })

  afterAll(async () => {
    if (pool) await pool.end()
  })

  it('applies each migration once and records them in schema_migrations', async () => {
    await runMigrations(pool)
    const { rows: first } = await pool.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations ORDER BY filename',
    )
    expect(first.length).toBeGreaterThan(0)

    await runMigrations(pool)
    const { rows: second } = await pool.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations ORDER BY filename',
    )
    expect(second).toEqual(first)
  })

  it('seeds OMOP vocabulary tables from the catalogues', async () => {
    await runMigrations(pool)
    const { rows: concepts } = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM concept')
    const { rows: maps } = await pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM source_to_concept_map',
    )
    const { rows: acuity } = await pool.query<{ concept_code: string; concept_name: string }>(
      `SELECT c.concept_code, c.concept_name
         FROM source_to_concept_map m
         JOIN concept c ON c.concept_id = m.target_concept_id
        WHERE m.source_code = 'vision-loin' AND m.target_vocabulary_id = 'LOINC'`,
    )
    expect(Number(concepts[0]?.n)).toBeGreaterThan(50)
    expect(Number(maps[0]?.n)).toBeGreaterThan(20)
    expect(acuity[0]).toEqual({ concept_code: '28631-0', concept_name: 'Visual acuity study' })
  })

  it('creates OMOP vocabulary pack satellites', async () => {
    await runMigrations(pool)
    const { rows } = await pool.query<{ tab: string }>(
      `SELECT table_name AS tab FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN (
            'vocabulary_pack', 'concept_relationship', 'concept_synonym',
            'concept_ancestor', 'relationship'
          )
        ORDER BY 1`,
    )
    expect(rows.map((r) => r.tab)).toEqual([
      'concept_ancestor',
      'concept_relationship',
      'concept_synonym',
      'relationship',
      'vocabulary_pack',
    ])
    const { rows: seq } = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_class WHERE relkind = 'S' AND relname = 'kenelafia_concept_id_seq'
       ) AS exists`,
    )
    expect(seq[0]?.exists).toBe(true)
  })

  it('is safe under concurrent callers (parallel test workers / multi-replica boot)', async () => {
    await Promise.all([runMigrations(pool), runMigrations(pool), runMigrations(pool)])
    const { rows } = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM schema_migrations',
    )
    expect(Number(rows[0]?.count ?? 0)).toBeGreaterThan(0)
  })

  /**
   * The database does not go backwards: a migration may drop what an older image still reads, and
   * no migration has an inverse. The rollback runbook nonetheless amounts to « redeploy the previous
   * tag and restart » — an older image would boot against a schema ahead of it and serve queries
   * aimed at columns that are gone, during an incident, while following the procedure.
   *
   * The residue is removed in a `finally`: this database is shared and persistent, and one forgotten
   * row in `schema_migrations` would fail ALL later runs, permanently.
   */
  it('refuses to boot against a database that is AHEAD of this image', async () => {
    const phantom = '999_migration_from_a_newer_image.sql'
    await runMigrations(pool)
    await pool.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [phantom])
    try {
      await expect(runMigrations(pool)).rejects.toThrow(/newer than this image/)
    } finally {
      await pool.query('DELETE FROM schema_migrations WHERE filename = $1', [phantom])
    }
    // And the refusal is not sticky: once cleaned up, the database boots normally again.
    await expect(runMigrations(pool)).resolves.toBeUndefined()
  })
})

/**
 * A migration that fails is undone whole: neither its first statements nor its ledger row survive,
 * so the next start retries it instead of believing it applied. Each case ships the real schema plus
 * one extra file, in a directory of its own.
 */
describe('a migration that fails', () => {
  let pool: pg.Pool
  let dirs: string[] = []

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  afterEach(async () => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    dirs = []
    await pool.query("DELETE FROM schema_migrations WHERE filename LIKE '900_%'")
  })

  afterAll(async () => {
    if (pool) await pool.end()
  })

  /** Every shipped migration, then `name` holding `sql`. */
  function chainEndingWith(name: string, sql: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'kenelafia-migrations-'))
    dirs.push(dir)
    const shipped = fileURLToPath(new URL('../../migrations/', import.meta.url))
    for (const file of readdirSync(shipped).filter((f) => f.endsWith('.sql'))) {
      copyFileSync(join(shipped, file), join(dir, file))
    }
    writeFileSync(join(dir, name), sql)
    return dir
  }

  const ledgerHas = async (name: string) =>
    (await pool.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [name])).rowCount === 1

  it('leaves neither its first statements nor its ledger row, and the shipped chain still starts', async () => {
    const dir = chainEndingWith(
      '900_fails_halfway.sql',
      'CREATE TABLE migration_half_done (id int);\nSELECT 1 / 0;',
    )

    await expect(runMigrations(pool, dir)).rejects.toMatchObject({ code: '22012' })

    const { rows } = await pool.query<{ table: string | null }>(
      "SELECT to_regclass('migration_half_done')::text AS table",
    )
    expect(rows[0]?.table).toBeNull()
    expect(await ledgerHas('900_fails_halfway.sql')).toBe(false)
    await expect(runMigrations(pool)).resolves.toBeUndefined()
  })

  it('whose connection dies reports why it failed, not the rollback that could not run after it', async () => {
    const dir = chainEndingWith(
      '900_loses_its_connection.sql',
      'SELECT pg_terminate_backend(pg_backend_pid());',
    )

    // 57P01: the server ended the session. A rollback on a dead connection fails with no code at all.
    await expect(runMigrations(pool, dir)).rejects.toMatchObject({ code: '57P01' })

    expect(await ledgerHas('900_loses_its_connection.sql')).toBe(false)
  })
})

describe('createPool registers an idle-client error listener (#29)', () => {
  it('attaches pool.on("error") so idle kills are logged, not unhandled', () => {
    process.env.DATABASE_URL = TEST_DB
    const p = createPool()
    try {
      expect(p.listenerCount('error')).toBeGreaterThan(0)
      // Emitting must not throw — the listener swallows into structured log.
      expect(() => p.emit('error', new Error('simulated idle kill'))).not.toThrow()
    } finally {
      void p.end()
    }
  })
})

/** Build a pool with env overrides applied only for the `createPool()` call. */
function poolWith(overrides: Record<string, string>): pg.Pool {
  const saved: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(overrides)) {
    saved[key] = process.env[key]
    process.env[key] = value
  }
  try {
    return createPool()
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('pool timeout guards', () => {
  let pool: pg.Pool
  const spare: pg.Pool[] = []

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    // Schema already applied, so the guarded runs below reduce to the lock wait.
    await runMigrations(pool)
  })

  afterEach(async () => {
    while (spare.length) await spare.pop()?.end()
  })

  afterAll(async () => {
    if (pool) await pool.end()
  })

  const guardedPool = (overrides: Record<string, string>): pg.Pool => {
    const created = poolWith(overrides)
    created.on('error', () => {
      // Expected: these pools exist to get their sessions killed by the server.
      // Without a listener node-pg would escalate it to an unhandled error.
    })
    spare.push(created)
    return created
  }

  it('ships both guards to every pooled session', async () => {
    // Fails loudly if `pg` ever stops forwarding these: an ignored option would
    // leave the guard absent server-side while the config still looks right.
    const { rows } = await pool.query<{ lock: string; idle: string }>(
      'SELECT current_setting($1) AS lock, current_setting($2) AS idle',
      ['lock_timeout', 'idle_in_transaction_session_timeout'],
    )
    expect(rows[0]).toEqual({ lock: '10s', idle: '30s' })
  })

  it('aborts a statement that queues too long for a lock', async () => {
    const holder = new pg.Client({ connectionString: TEST_DB })
    await holder.connect()
    await holder.query('BEGIN')
    await holder.query('LOCK TABLE schema_migrations IN ACCESS EXCLUSIVE MODE')
    const guarded = guardedPool({ PG_LOCK_TIMEOUT_MS: '250' })
    const waiter = await guarded.connect()
    try {
      await waiter.query('BEGIN')
      await expect(
        waiter.query('LOCK TABLE schema_migrations IN ACCESS EXCLUSIVE MODE'),
      ).rejects.toMatchObject({ code: '55P03' })
      await waiter.query('ROLLBACK')
    } finally {
      waiter.release()
      await holder.query('ROLLBACK')
      await holder.end()
    }
  })

  // No error listener on the client here: the pool must bring its own, or the server killing a lent
  // session is an uncaught exception that exits the process (Vitest reports it as an error).
  it('kills a session left idle inside an open transaction', async () => {
    const guarded = guardedPool({ PG_IDLE_IN_TX_TIMEOUT_MS: '250' })
    const client = await guarded.connect()
    await client.query('BEGIN')
    await sleep(900)
    await expect(client.query('SELECT 1')).rejects.toThrow(/not queryable/)
    client.release(true)
  })

  it('lets a migration runner wait out a lock held longer than the guards', async () => {
    const holder = new pg.Client({ connectionString: TEST_DB })
    await holder.connect()
    await holder.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK])
    const guarded = guardedPool({ PG_LOCK_TIMEOUT_MS: '250', PG_STATEMENT_TIMEOUT_MS: '400' })
    try {
      const running = runMigrations(guarded).then(
        () => 'completed' as const,
        (err: unknown) => err,
      )
      // Past both guards: unexempted, the waiter would already be dead (55P03/57014).
      await sleep(1000)
      await holder.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK])
      expect(await running).toBe('completed')
    } finally {
      await holder.end()
    }
  })

  it('hands migration connections back to the pool with guards intact', async () => {
    const guarded = guardedPool({ PG_LOCK_TIMEOUT_MS: '7000', PG_STATEMENT_TIMEOUT_MS: '11000' })
    // runMigrations disables both guards to take the advisory lock. If it failed to
    // restore them, this connection would rejoin the pool permanently unprotected.
    await runMigrations(guarded)
    const { rows } = await guarded.query<{ lock: string; statement: string }>(
      'SELECT current_setting($1) AS lock, current_setting($2) AS statement',
      ['lock_timeout', 'statement_timeout'],
    )
    expect(rows[0]).toEqual({ lock: '7s', statement: '11s' })
  })

  it('runs the migration loop with statement_timeout disabled, lock_timeout restored', async () => {
    // A migration that rewrites a populated table can legitimately run past the 30s serving-path
    // guard. The migration session must therefore keep statement_timeout DISABLED, or the one-shot
    // migrate job dies with 57014 mid-deploy and the API never starts. lock_timeout, by contrast, stays at the modest pool
    // default so a single migration statement cannot queue forever behind a lock.
    //
    // Sabotage oracle: re-add `RESET statement_timeout` after the advisory-lock acquisition and
    // statement_timeout reverts to '30s' here — this expectation fails.
    const client = await pool.connect()
    try {
      await beginMigrationSession(client)
      const { rows } = await client.query<{ statement: string; lock: string }>(
        "SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock",
      )
      expect(rows[0]).toEqual({ statement: '0', lock: '10s' })
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK])
      await client.query('RESET statement_timeout')
      await client.query('RESET lock_timeout')
      client.release()
    }
  })
})
