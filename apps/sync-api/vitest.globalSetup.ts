/**
 * One migrated template per Vitest run; each test file gets a clone (`vitest.setup.ts`). Database
 * names must end in `_test` so dev data is never touched. Runs once before workers start.
 */
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'

/** Mirrors `docker-compose.dev.yml` (user, password, port); only the database name differs. */
const DEFAULT_TEST_DATABASE_URL = 'postgres://kenelafia:kenelafia@localhost:5433/kenelafia_test'

/** Connections the teardown drops the run's databases over (one database per test file). */
const DROP_CONCURRENCY = 6

/** A run interrupted before its teardown leaves databases behind; older than this, they are swept. */
const STALE_AFTER_SECONDS = 6 * 60 * 60

function withDatabase(url: string, name: string): string {
  const target = new URL(url)
  target.pathname = `/${name}`
  return target.toString()
}

export default async function setup(): Promise<(() => Promise<void>) | void> {
  const url = process.env.TEST_DATABASE_URL || DEFAULT_TEST_DATABASE_URL
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''))
  if (!/^[a-z0-9_]+_test$/.test(name)) {
    throw new Error(
      [
        `sync-api tests refuse TEST_DATABASE_URL database "${name}": its name must end in "_test".`,
        '',
        'The suites create sites, users and a platform operator with test credentials. Pointed at',
        'the database `pnpm dev` uses, they break it (and it breaks them) — see vitest.globalSetup.ts.',
        '',
        `Fix: unset TEST_DATABASE_URL, or point it at a dedicated database (default ${DEFAULT_TEST_DATABASE_URL}).`,
        'A root `.env` copied from an older `.env.example` may still carry the dev URL.',
      ].join('\n'),
    )
  }
  process.env.VOCABULARY_PACK_DIR = join(tmpdir(), 'kenelafia-test-no-vocabulary-packs')

  const stem = name.replace(/_test$/, '')
  const runId = `r${Math.floor(Date.now() / 1000).toString(36)}${randomBytes(3).toString('hex')}`
  const template = `${stem}_${runId}_tpl_test`

  const admin = new pg.Client({ connectionString: withDatabase(url, 'postgres') })
  try {
    await admin.connect()
  } catch {
    return
  }
  try {
    await sweepStaleRuns(admin, stem)
    await admin.query(`CREATE DATABASE "${template}"`)
  } finally {
    await admin.end()
  }

  const templateUrl = withDatabase(url, template)
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = templateUrl
  const { createPool, runMigrations } = await import('./src/db/db.js')
  const pool = createPool()
  try {
    await runMigrations(pool)
  } finally {
    await pool.end()
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
  }

  process.env.KENELAFIA_TEST_DB_TEMPLATE = template
  process.env.KENELAFIA_TEST_DB_PREFIX = `${stem}_${runId}`
  process.env.TEST_DATABASE_URL = url
  process.env.DATABASE_URL = url

  return async () => {
    const pool = new pg.Pool({ connectionString: withDatabase(url, 'postgres'), max: DROP_CONCURRENCY })
    try {
      await dropRun(pool, stem, runId)
    } finally {
      await pool.end()
    }
  }
}

/**
 * The exact shape of a database this harness creates: `<stem>_r<start, base 36><6 hex>_tpl_test` or
 * `…_f<8 hex>_test`. Matched whole, so no other database — a developer's, another tool's — can ever
 * be swept by a looser pattern.
 */
function harnessDatabase(stem: string): RegExp {
  return new RegExp(`^${stem}_r([0-9a-z]+)([0-9a-f]{6})_(tpl|f[0-9a-f]{8})_test$`)
}

async function harnessDatabases(
  client: pg.ClientBase | pg.Pool,
  stem: string,
): Promise<RegExpExecArray[]> {
  const shape = harnessDatabase(stem)
  const { rows } = await client.query<{ datname: string }>('SELECT datname FROM pg_database')
  return rows.map((r) => shape.exec(r.datname)).filter((m): m is RegExpExecArray => m !== null)
}

/** Drop the databases a crashed run left: their name carries the run's start time (base 36). */
async function sweepStaleRuns(client: pg.Client, stem: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  for (const match of await harnessDatabases(client, stem)) {
    if (now - Number.parseInt(match[1], 36) > STALE_AFTER_SECONDS) {
      await client.query(`DROP DATABASE IF EXISTS "${match[0]}" WITH (FORCE)`)
    }
  }
}

/** Drop every database of this run — the template and each test file's — a few at a time. */
async function dropRun(pool: pg.Pool, stem: string, runId: string): Promise<void> {
  const mine = (await harnessDatabases(pool, stem)).filter((m) => `r${m[1]}${m[2]}` === runId)
  await Promise.all(mine.map((m) => pool.query(`DROP DATABASE IF EXISTS "${m[0]}" WITH (FORCE)`)))
}
