import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { asTenant, createPool, runMigrations, withTenant, withTransaction } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { TEST_DB } from '../sync/testHelpers.js'

/**
 * Pins one round trip for tenant setup and that `set_config('role', …, true)` switches
 * `current_user` to the app role (RLS depends on that, not on staying superuser).
 */
describe('withTenant — one round trip carries both settings (#346)', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
  })

  afterAll(async () => {
    await pool?.end()
  })

  it('issues a single parameterised set_config for the role and the site predicate', async () => {
    const statements: { sql: string; params: unknown }[] = []
    const recording = Object.create(pool) as pg.Pool
    recording.connect = (async () => {
      const client = await pool.connect()
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>
      client.query = ((sql: unknown, params?: unknown) => {
        if (typeof sql === 'string') statements.push({ sql, params })
        return query(sql, params)
      }) as typeof client.query
      return client
    }) as typeof pool.connect

    await withTenant(recording, 'site-under-test', async (client) => {
      await client.query('SELECT 1')
      return null
    })

    const setup = statements.filter((s) => s.sql.includes('set_config'))
    expect(setup).toHaveLength(1)
    expect(setup[0]?.params).toEqual(['role', 'kenelafia_app', 'app.current_site', 'site-under-test'])
    expect(statements.some((s) => /SET\s+LOCAL\s+ROLE/i.test(s.sql))).toBe(false)
  })
})

describe('withTenant — the role actually switches, so RLS enforces (#346)', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  afterAll(async () => {
    await pool?.end()
  })

  it('sets current_user to the app role and the tenant predicate to the site', async () => {
    const siteId = `test-site-withtenant-${randomUUID().slice(0, 8)}`
    const context = await withTenant(pool, siteId, async (client) => {
      const res = await client.query<{ current_user: string; site: string }>(
        'SELECT current_user, current_setting($1) AS site',
        ['app.current_site'],
      )
      return res.rows[0]
    })

    expect(context?.current_user).toBe('kenelafia_app')
    expect(context?.site).toBe(siteId)
  })

  it('asTenant switches an owner transaction to the tenant and back, and RLS holds inside', async () => {
    const siteId = `test-site-astenant-${randomUUID().slice(0, 8)}`
    const seen = await withTransaction(pool, async (client) => {
      const who = async () =>
        (
          await client.query<{ current_user: string; site: string | null }>(
            'SELECT current_user, current_setting($1, true) AS site',
            ['app.current_site'],
          )
        ).rows[0]
      const before = await who()
      const inside = await asTenant(client, siteId, async () => ({
        ...(await who()),
        foreign: (await client.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM facility_users'))
          .rows[0]?.n,
      }))
      const after = await who()
      return { before, inside, after }
    })
    expect(seen.inside.current_user).toBe('kenelafia_app')
    expect(seen.inside.site).toBe(siteId)
    expect(seen.inside.foreign).toBe(0)
    expect(seen.after.current_user).toBe(seen.before.current_user)
    expect(seen.after.current_user).not.toBe('kenelafia_app')
    expect(seen.after.site ?? '').toBe('')
  })
})
