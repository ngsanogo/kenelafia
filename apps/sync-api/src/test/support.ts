import type pg from 'pg'
import { databaseUrl } from '../db/db.js'

/**
 * Integration helpers: missing PostgreSQL or object storage must fail the suite, not pass quietly.
 */
export async function requireDatabase(pool: pg.Pool): Promise<void> {
  try {
    await pool.query('SELECT 1')
  } catch (err) {
    throw new Error(
      [
        `PostgreSQL is unreachable at ${databaseUrl()} — integration tests CANNOT run.`,
        '',
        'These suites assert against a real database on purpose (RLS, migrations, tenant',
        'isolation). Running them without one would prove nothing, so they fail instead of',
        'quietly passing.',
        '',
        'Fix: run `pnpm test:server`, which starts PostgreSQL for you (or `pnpm db:up` first).',
      ].join('\n'),
      { cause: err },
    )
  }
}

/** Fail in `beforeAll` when RustFS is required but unreachable (same rule as `requireDatabase`). */
export async function requireObjectStorage(endpoint: string): Promise<void> {
  const url = `${endpoint.replace(/\/$/, '')}/health`
  let ok = false
  let cause: unknown
  try {
    ok = (await fetch(url, { signal: AbortSignal.timeout(3000) })).ok
  } catch (err) {
    cause = err
  }
  if (ok) return
  throw new Error(
    [
      `Object storage (RustFS) is unreachable at ${endpoint} — attachment tests CANNOT run.`,
      '',
      'This suite asserts a real presign → PUT → complete → download round-trip against a real',
      'store, including at-rest encryption. Running it without one would prove nothing, so it',
      'fails instead of quietly passing.',
      '',
      'Fix: run `pnpm test:server`, which starts RustFS for you (or `pnpm db:up` first).',
    ].join('\n'),
    { cause },
  )
}

/** Assert a prerequisite from an earlier step; missing values fail instead of skipping. */
export function assertReady<T>(
  value: T | null | undefined,
  name: string,
): asserts value is NonNullable<T> {
  if (value === null || value === undefined || value === '') {
    throw new Error(
      `${name} is missing: an earlier step of this suite failed without reporting it. ` +
        'This test depends on it, so it fails rather than passing on an empty state.',
    )
  }
}
