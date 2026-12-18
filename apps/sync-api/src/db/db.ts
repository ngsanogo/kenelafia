import pg from 'pg'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { errorCode, errorName, log } from '../runtime/observability.js'
import { seedOmopVocabulary } from '../vocabulary/vocabularySeed.js'
import { loadOpenVocabularyPacks } from '../vocabulary/openPacks.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

const TENANT_ROLE = 'kenelafia_app'

// Stable key for the migration advisory lock. Any bigint works as long as it is
// constant across processes; picked once and never changed.
export const MIGRATION_ADVISORY_LOCK = 4_915_012
/** Separate lock so pack loaders do not nest inside the migration lock. */
export const VOCABULARY_PACK_ADVISORY_LOCK = 4_915_013

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim()
  if (!url) {
    // Fail-closed: never invent localhost credentials / wrong port.
    // Native: `pnpm dev` / `pnpm test:server` set DATABASE_URL explicitly; compose injects it.
    throw new Error(
      'DATABASE_URL must be set (see .env.example for the local development URL). Refusing to guess.',
    )
  }
  return url
}

/**
 * Server-side guards, sent in the connection startup packet so every pooled
 * session carries them:
 *
 * - `statement_timeout` caps a single runaway query.
 * - `lock_timeout` caps how long a query queues for a lock. Without it one
 *   blocked statement parks behind a lock forever and every later request piles
 *   up behind it — the whole API stalls on a single stuck row.
 * - `idle_in_transaction_session_timeout` kills sessions that opened a
 *   transaction, took locks, then went idle (a missing COMMIT/ROLLBACK, or a
 *   caller awaiting something slow inside `withTenant`). Those hold locks and
 *   pin the xmin horizon while doing nothing.
 */
export function createPool(): pg.Pool {
  const max = requirePositiveInt(process.env.PG_POOL_MAX, 20, 'PG_POOL_MAX')
  const idleTimeoutMillis = requirePositiveInt(
    process.env.PG_IDLE_TIMEOUT_MS,
    30_000,
    'PG_IDLE_TIMEOUT_MS',
  )
  const connectionTimeoutMillis = requirePositiveInt(
    process.env.PG_CONNECT_TIMEOUT_MS,
    5_000,
    'PG_CONNECT_TIMEOUT_MS',
  )
  const statementTimeout = requirePositiveInt(
    process.env.PG_STATEMENT_TIMEOUT_MS,
    30_000,
    'PG_STATEMENT_TIMEOUT_MS',
  )
  const lockTimeout = requirePositiveInt(process.env.PG_LOCK_TIMEOUT_MS, 10_000, 'PG_LOCK_TIMEOUT_MS')
  const idleInTransactionTimeout = requirePositiveInt(
    process.env.PG_IDLE_IN_TX_TIMEOUT_MS,
    30_000,
    'PG_IDLE_IN_TX_TIMEOUT_MS',
  )
  const pool = new pg.Pool({
    connectionString: databaseUrl(),
    max,
    idleTimeoutMillis,
    connectionTimeoutMillis,
    statement_timeout: statementTimeout,
    lock_timeout: lockTimeout,
    idle_in_transaction_session_timeout: idleInTransactionTimeout,
  })
  // Idle clients the server closes emit `error` on the pool. Without a listener, node-pg
  // escalates that into an unhandled rejection and the process exits. Log only — recycle is
  // expected here.
  pool.on('error', (err) => {
    log('error', 'pg_pool_idle_client_error', { error: errorName(err), code: errorCode(err) })
  })
  // The listener above covers IDLE clients only: the pool detaches it from a client it lends out.
  // When the server kills a lent client's session (`idle_in_transaction_session_timeout` above, an
  // operator, a restart), node-pg emits `error` on that client, and with no listener that is an
  // uncaught exception: the whole process exited for one stuck request. The query in flight already
  // rejects with that error and the pool discards the dead client on release, so the request that
  // held it fails on its own. All that is left is to remember the error: see `isDatabaseUnavailable`.
  pool.on('connect', (client) => {
    client.on('error', (err) => lostConnections.add(err))
  })
  return pool
}

function requirePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive finite number (got ${JSON.stringify(raw)})`)
  }
  return n
}

export async function checkDb(pool: pg.Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  }
}

const MIGRATIONS_DIR = join(__dirname, '../../migrations')

/** Migration files, sorted — the ledger keys and the downgrade-guard `known` set. */
function listMigrationFiles(migrationsDir: string): string[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
}

/**
 * Prepare a borrowed client to run the migration loop, and take the serialization advisory lock.
 *
 * Both `statement_timeout` and `lock_timeout` abort a *waiting* `pg_advisory_lock`, and that wait
 * IS the serialization point: a replica or test worker queued behind a longer migration must sit it
 * out, not die with 57014/55P03. So both guards are disabled to acquire the lock.
 *
 * Then `lock_timeout` is restored to the modest pool default — a single migration statement must not
 * queue forever behind a lock (e.g. an `ALTER` waiting on the previous image still serving during a
 * rolling deploy). But `statement_timeout` is left DISABLED for the migrations themselves: this
 * one-shot migrate job is a controlled maintenance operation, and a migration that rewrites a
 * populated table can legitimately run far past the 30 s serving-path guard. Capping migrations at
 * 30 s protects nothing here — nothing else touches the database during the one-shot job — and
 * would abort the deploy with 57014 on the first facility whose data outgrows the window, i.e.
 * exactly when it hurts most. The caller's `finally` RESETs both guards before the client returns
 * to the pool, so the serving path is unaffected.
 */
export async function beginMigrationSession(client: pg.PoolClient): Promise<void> {
  await client.query('SET statement_timeout = 0')
  await client.query('SET lock_timeout = 0')
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK])
  await client.query('RESET lock_timeout')
  // statement_timeout deliberately stays 0 for the migration loop — see the doc comment above.
}

/**
 * Apply pending SQL migrations, exactly once each, in file-name order, safely under concurrency.
 *
 * A session-level advisory lock serializes concurrent runners so their DDL never collides on the
 * shared catalog (Postgres "tuple concurrently updated"). This matters both when several sync-api
 * replicas boot together and when parallel test workers each call this on the same database. A
 * `schema_migrations` ledger records what has been applied, so each file runs once and the schema
 * version is observable. Each file is committed atomically, together with its ledger row.
 *
 * Then the OMOP vocabulary rows are re-seeded from the catalogues and the open packs are loaded.
 *
 * `migrationsDir` is the shipped `migrations/` everywhere but in the tests of the runner itself,
 * which need a migration that fails.
 */
export async function runMigrations(pool: pg.Pool, migrationsDir = MIGRATIONS_DIR): Promise<void> {
  const files = listMigrationFiles(migrationsDir)
  const client = await pool.connect()
  try {
    await beginMigrationSession(client)
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         filename text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    )
    const { rows } = await client.query<{ filename: string }>('SELECT filename FROM schema_migrations')
    const applied = new Set(rows.map((r) => r.filename))

    // Fail-closed: the database does not go backwards. A migration may drop what an older image
    // still reads, and a rollback is « redeploy the previous tag and restart »: an older image would
    // then serve queries against columns that are gone. A server that does not start is visible and
    // gets fixed; a server serving an unknown schema corrupts silently.
    const known = new Set(files)
    const ahead = [...applied].filter((f) => !known.has(f)).sort((a, b) => a.localeCompare(b))
    if (ahead.length > 0) {
      throw new Error(
        `Database newer than this image: ${ahead.length} unknown migration(s) — ${ahead.join(', ')}. ` +
          `This image cannot serve that schema safely (columns it expects may have been dropped). ` +
          `Redeploy the matching tag, or restore the database to that tag's state (the operator's restore procedure).`,
      )
    }

    for (const file of files) {
      if (applied.has(file)) continue
      const sql = readFileSync(join(migrationsDir, file), 'utf8')
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file])
        await client.query('COMMIT')
      } catch (err) {
        // A failed ROLLBACK leaves the session unusable; the `finally` below then destroys it.
        await rollbackAfterFailure(client)
        throw err
      }
    }

    // Vocabulary rows are DATA derived from the catalogues, not DDL. Re-seed on every migrate so a
    // catalogue addition reaches PostgreSQL without a second SQL dump.
    await client.query('BEGIN')
    try {
      await seedOmopVocabulary(client)
      await client.query('COMMIT')
    } catch (err) {
      await rollbackAfterFailure(client)
      throw err
    }
    // Packs after the catalogue commit — no-op when var/vocabulary/ is empty (CI / fresh clone).
    await client.query('SELECT pg_advisory_lock($1)', [VOCABULARY_PACK_ADVISORY_LOCK])
    try {
      await loadOpenVocabularyPacks(client)
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [VOCABULARY_PACK_ADVISORY_LOCK])
    }
  } finally {
    // Deliberately NOT `withTransaction`: this owns a session-level advisory lock and commits one
    // transaction PER migration file, so it is not a single transaction to wrap.
    //
    // The cleanup is guarded because it is itself three round trips. Unguarded, a connection that
    // died mid-migration made the first of them throw out of the `finally`, and `client.release()`
    // never ran at all — leaking the connection outright, which is worse than the bare release it
    // sat next to. Now every failure still reaches `release`, and hands it the error so a client
    // whose session guards we could not restore is DESTROYED rather than lent to the next caller
    // with `statement_timeout` and `lock_timeout` still disabled.
    let unusable: Error | undefined
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK])
      // statement_timeout is left DISABLED for the whole migration loop on purpose (see
      // `beginMigrationSession`), so this RESET is load-bearing on EVERY path, not just the error
      // one: without it the borrowed client would rejoin the pool unguarded and every later caller
      // would run without a statement_timeout. RESET restores the pool's startup value.
      await client.query('RESET statement_timeout')
      await client.query('RESET lock_timeout')
    } catch (err) {
      unusable = err instanceof Error ? err : new Error(String(err))
    }
    client.release(unusable)
  }
}

/**
 * Run `fn` inside one transaction, on one pooled client, and hand that client back in a state
 * the next borrower can trust.
 *
 * Centralizes two correctness-critical behaviors so every transactional caller gets them:
 *
 * 1. **A failing ROLLBACK must not replace the original error.** When the backend is gone —
 *    killed by `idle_in_transaction_session_timeout` (see `createPool`), a network drop, a
 *    restart — the ROLLBACK itself rejects, and that rejection would propagate *from the catch
 *    block* instead of the real error. The caller would then be told "Connection terminated"
 *    about a request that actually failed on a constraint. Here the ROLLBACK is isolated so the
 *    original error is always what surfaces.
 *
 * 2. **A bare `client.release()` returns a broken client to the pool.** node-postgres only
 *    destroys a client when `release` is given a truthy argument; otherwise the connection goes
 *    back for the next borrower to inherit — possibly dead, possibly still inside an open
 *    transaction. The failure then lands on an unrelated later request, which is the hardest
 *    kind to diagnose.
 *
 * When the client is destroyed, and why not always: destroying on every thrown error would be
 * the simpler rule and the wrong one — a duplicate-key rejection is an ordinary outcome here
 * (`createSite` relies on one), the ROLLBACK after it succeeds, and the connection is provably
 * clean. Tearing down and re-establishing a connection for every 23505 would churn the pool for
 * no gain. So the discriminator is not "did `fn` fail" but "do we still know what state this
 * connection is in": if the ROLLBACK succeeded we do, and we keep it; if the ROLLBACK failed we
 * do not, and we destroy it.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  /** Set only when the ROLLBACK ALSO failed — i.e. this connection's state is unknown. */
  let unusable: Error | undefined
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    unusable = await rollbackAfterFailure(client)
    throw err
  } finally {
    client.release(unusable)
  }
}

/**
 * ROLLBACK after a failure without letting the ROLLBACK's own error replace the failure's (defect 1
 * of `withTransaction`): the caller rethrows the ORIGINAL error. Returns the ROLLBACK's error when it
 * failed too — the connection's state is then unknown and it must not go back to the pool.
 */
async function rollbackAfterFailure(client: pg.PoolClient): Promise<Error | undefined> {
  try {
    await client.query('ROLLBACK')
    return undefined
  } catch (rollbackErr) {
    return rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr))
  }
}

/**
 * Is this error PostgreSQL refusing a duplicate on ONE named constraint?
 *
 * `constraint` is deliberately required rather than optional. A bare "any 23505" test reads as
 * more robust and is the opposite: an INSERT usually touches several unique constraints, so an
 * unqualified match hands the caller's friendly message ("that username is taken") to a collision
 * that was actually a primary-key clash — a wrong answer instead of a 500, which is worse than
 * the 500. Naming the constraint means an unexpected duplicate keeps surfacing as a real fault.
 */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  if (typeof err !== 'object' || err === null) return false
  const e = err as { code?: unknown; constraint?: unknown }
  return e.code === '23505' && e.constraint === constraint
}

/**
 * Is this error PostgreSQL refusing to remove a row ONE named foreign key still points at? Named
 * for the same reason as {@link isUniqueViolation}: another key's refusal stays a real fault.
 */
export function isForeignKeyViolation(err: unknown, constraint: string): boolean {
  if (typeof err !== 'object' || err === null) return false
  const e = err as { code?: unknown; constraint?: unknown }
  return e.code === '23503' && e.constraint === constraint
}

/**
 * The errors that ended a connection to PostgreSQL. node-postgres rejects the queries in flight
 * with the same object, so this tells its ECONNRESET from a workstation that hung up mid-request.
 */
const lostConnections = new WeakSet<Error>()

/**
 * No connection, starting, stopping, crashed, or every connection taken. Not 08P01: PostgreSQL
 * answers it to a query that binds the wrong number of parameters, which is a bug.
 */
const UNAVAILABLE_SQLSTATE = /^(0800[0-7]|57P0[123]|53300)$/

/**
 * Node's answers when a connection cannot be opened, so never about the caller's own connection.
 * Object storage and SMS catch theirs.
 */
const UNREACHABLE_CODES = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
])

/** node-postgres gives these no code. `dbUnavailable.test.ts` pins them with real outages. */
const UNAVAILABLE_MESSAGES = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
  'Client has encountered a connection error and is not queryable',
])

/**
 * Is this error PostgreSQL being out of reach, rather than a fault of the request? The same
 * request may succeed later, so it must be reported neither as a bug nor as an unreadable record.
 * A statement the server refused or cut short (`statement_timeout`, a constraint) is not one: the
 * database answered.
 */
export function isDatabaseUnavailable(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (lostConnections.has(err)) return true
  const { code } = err as { code?: unknown }
  if (typeof code === 'string') return UNAVAILABLE_SQLSTATE.test(code) || UNREACHABLE_CODES.has(code)
  return UNAVAILABLE_MESSAGES.has(err.message)
}

/**
 * Switch the CURRENT transaction to the tenant role for `siteId`.
 *
 * One round trip for both transaction-scoped settings:
 * `set_config('role', TENANT_ROLE, true)` is exactly `SET LOCAL ROLE TENANT_ROLE`: assigning the
 * `role` GUC runs the same assign hook that switches `current_user` to the non-superuser app role
 * RLS is enforced under (the isolation proof in withTenant.test.ts asserts `current_user` really
 * becomes it, and the multi-tenant integration test proves cross-site reads stay blocked). Because
 * both are plain `set_config` calls they can be issued in a single parameterised statement, so the
 * role name and siteId never touch the SQL string.
 */
async function enterTenant(client: pg.PoolClient, siteId: string): Promise<void> {
  await client.query('SELECT set_config($1, $2, true), set_config($3, $4, true)', [
    'role',
    TENANT_ROLE,
    'app.current_site',
    siteId,
  ])
}

export async function withTenant<T>(
  pool: pg.Pool,
  siteId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  // `SET LOCAL` and `set_config(..., true)` are both transaction-scoped, so they must run inside
  // the transaction withTransaction opens — and they are undone by its COMMIT or ROLLBACK either
  // way, which is what keeps the tenant context from leaking onto the next borrower. Every sync
  // request pays this setup once; on a high-latency link one round trip less is a real saving.
  return withTransaction(pool, async (client) => {
    await enterTenant(client, siteId)
    return fn(client)
  })
}

/**
 * Run `fn` under the tenant role for `siteId` INSIDE a transaction the caller already holds as the
 * owner, then give the transaction back to the owner role.
 *
 * For the few acts that must commit, atomically, a write the tenant role may not make (a
 * cross-tenant table such as `facility_api_keys`, the `sites` row, the platform journal) together
 * with tenant rows (an access-audit entry, a facility account). The tenant rows go through here so
 * RLS checks them like any other; the owner writes stay outside, and each of them is a named
 * exception in `rlsScope.ts`.
 *
 * Not in a `finally`: when `fn` throws, the transaction is aborted and rolls back — the settings
 * with it — so restoring the role then would only fail with "current transaction is aborted" and
 * hide the real error.
 */
export async function asTenant<T>(
  client: pg.PoolClient,
  siteId: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  await enterTenant(client, siteId)
  const result = await fn(client)
  // `none` is `SET LOCAL ROLE NONE`: back to the session's login role for the rest of the transaction.
  await client.query('SELECT set_config($1, $2, true), set_config($3, $4, true)', [
    'role',
    'none',
    'app.current_site',
    '',
  ])
  return result
}
