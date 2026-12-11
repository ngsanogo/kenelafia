import { randomInt } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPool, isUniqueViolation, withTransaction } from './db.js'
import { requireDatabase } from '../test/support.js'
import { TEST_DB } from '../sync/testHelpers.js'

/**
 * `withTransaction` against PostgreSQL, including the case the helper exists for: a
 * connection that dies inside the transaction, so that the ROLLBACK fails too. A session ends
 * itself with `pg_terminate_backend(pg_backend_pid())`, or is ended from another connection.
 */
let pool: pg.Pool

beforeAll(async () => {
  process.env.DATABASE_URL = TEST_DB
  pool = createPool()
  await requireDatabase(pool)
  await pool.query('CREATE TABLE IF NOT EXISTS transaction_probe (id int PRIMARY KEY)')
})

afterAll(async () => {
  await pool?.end()
})

const rowsWith = async (id: number) =>
  (await pool.query('SELECT 1 FROM transaction_probe WHERE id = $1', [id])).rowCount
const insert = (client: pg.PoolClient, id: number) =>
  client.query('INSERT INTO transaction_probe (id) VALUES ($1)', [id])

describe('withTransaction', () => {
  it('commits on success and hands the connection back for reuse', async () => {
    const id = randomInt(1, 2 ** 31 - 1)
    await pool.query('SELECT 1')
    const connections = pool.totalCount

    const result = await withTransaction(pool, async (client) => {
      await insert(client, id)
      return 'value'
    })

    expect(result).toBe('value')
    expect(await rowsWith(id)).toBe(1)
    expect(pool.totalCount).toBe(connections)
  })

  it('rolls back on failure, reports that failure, and keeps the connection, whose state is known', async () => {
    const id = randomInt(1, 2 ** 31 - 1)
    const boom = new Error('constraint violated')
    await pool.query('SELECT 1')
    const connections = pool.totalCount

    const failing = withTransaction(pool, async (client) => {
      await insert(client, id)
      throw boom
    })

    await expect(failing).rejects.toBe(boom)
    expect(await rowsWith(id)).toBe(0)
    // An ordinary failure must not cost a reconnect.
    expect(pool.totalCount).toBe(connections)
  })

  /**
   * The defect `withTransaction` exists to avoid: a bare `ROLLBACK` in the catch block rejects
   * too when the backend is gone, and that rejection would replace the real cause.
   */
  it('reports the ORIGINAL error when the connection dies, and never lends that connection again', async () => {
    const id = randomInt(1, 2 ** 31 - 1)
    await pool.query('SELECT 1')
    const connections = pool.totalCount

    const failing = withTransaction(pool, async (client) => {
      await insert(client, id)
      await client.query('SELECT pg_terminate_backend(pg_backend_pid())')
    })

    // 57P01: the server ended the session. The ROLLBACK after it fails with no SQLSTATE at all.
    await expect(failing).rejects.toMatchObject({ code: '57P01' })
    expect(pool.totalCount).toBe(connections - 1)
    expect(await rowsWith(id)).toBe(0)
  })

  it('reports a COMMIT that cannot run, and never lends that connection again', async () => {
    const id = randomInt(1, 2 ** 31 - 1)
    await pool.query('SELECT 1')
    const connections = pool.totalCount

    const failing = withTransaction(pool, async (client) => {
      await insert(client, id)
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      // Ended from a connection of its own: the work inside succeeded, the COMMIT finds no session.
      // pg_terminate_backend only signals, so wait until the session is gone before committing.
      const killer = createPool()
      await killer.query('SELECT pg_terminate_backend($1)', [rows[0].pid])
      const deadline = Date.now() + 10_000
      while (
        (await killer.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [rows[0].pid])).rowCount
      ) {
        if (Date.now() > deadline) throw new Error('the terminated session never went away')
      }
      await killer.end()
    })

    // Which words depend on when the client learns the session ended; all three say it did.
    await expect(failing).rejects.toThrow(
      /administrator command|not queryable|Connection terminated unexpectedly/,
    )
    expect(pool.totalCount).toBe(connections - 1)
    expect(await rowsWith(id)).toBe(0)
  })
})

describe('isUniqueViolation', () => {
  const dup = (constraint: string) => ({ code: '23505', constraint })

  it('matches only the constraint it is asked about', () => {
    expect(isUniqueViolation(dup('idx_site_bootstrap_username'), 'idx_site_bootstrap_username')).toBe(
      true,
    )
    // The reason the constraint argument is required rather than optional: a site primary-key
    // clash must NOT be reported to the caller as "that username is taken". A wrong answer is
    // worse than the 500 it replaces.
    expect(isUniqueViolation(dup('sites_pkey'), 'idx_site_bootstrap_username')).toBe(false)
  })

  it('ignores anything that is not a 23505, including look-alikes', () => {
    expect(isUniqueViolation({ code: '23503', constraint: 'x' }, 'x')).toBe(false)
    expect(isUniqueViolation(new Error('duplicate key'), 'x')).toBe(false)
    expect(isUniqueViolation(null, 'x')).toBe(false)
    expect(isUniqueViolation(undefined, 'x')).toBe(false)
    expect(isUniqueViolation('23505', 'x')).toBe(false)
  })
})
