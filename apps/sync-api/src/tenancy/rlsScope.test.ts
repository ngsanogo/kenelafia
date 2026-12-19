import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  FORCED_RLS_TABLES,
  POOL_LEVEL_RLS_ACCESS,
  forcedRlsTablesIn,
  queryCallSite,
  unlistedRlsAccess,
} from './rlsScope.js'
import { endsTransaction, roleSwitch } from './rlsScopeGuard.js'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')

/** A V8 stack as the guard sees it, frames given as `fn @ file` relative to `src/`. */
function stack(...frames: string[]): string {
  const lines = frames.map((frame) => {
    const [fn, file] = frame.split(' @ ')
    const at = `/repo/apps/sync-api/src/${file}:10:5`
    return fn === '' ? `    at ${at}` : `    at ${fn} (${at})`
  })
  return ['Error', '    at check (/repo/apps/sync-api/src/tenancy/rlsScopeGuard.ts:1:1)', ...lines].join(
    '\n',
  )
}

describe('endsTransaction', () => {
  it('recognises COMMIT, ROLLBACK and END, with optional space and semicolon', () => {
    expect(endsTransaction('COMMIT')).toBe(true)
    expect(endsTransaction('  rollback ;  ')).toBe(true)
    expect(endsTransaction('END;')).toBe(true)
    expect(endsTransaction('COMMIT work')).toBe(false)
    expect(endsTransaction(`COMMIT${' '.repeat(50_000)}x`)).toBe(false)
  })
})

describe('rlsScope — which statements are checked, and who is held to account', () => {
  it('names the forced-RLS tables a statement reads or writes, whatever the verb', () => {
    expect(forcedRlsTablesIn('SELECT role FROM facility_users WHERE site_id = $1')).toEqual([
      'facility_users',
    ])
    expect(
      forcedRlsTablesIn(
        `SELECT d.id FROM devices d LEFT JOIN facility_users u ON u.user_id = d.user_id`,
      ),
    ).toEqual(['facility_users'])
    expect(forcedRlsTablesIn('insert into access_audit (id) values ($1)')).toEqual(['access_audit'])
    expect(forcedRlsTablesIn('UPDATE sync_review SET reason = $1')).toEqual(['sync_review'])
    expect(forcedRlsTablesIn('SELECT 1 FROM access_audit_digest')).toEqual(['access_audit_digest'])
    expect(forcedRlsTablesIn('SELECT 1 FROM sites JOIN devices ON true')).toEqual([])
  })

  it('attributes a query to the first production frame, and an arrow callback to its author', () => {
    expect(
      queryCallSite(stack('membershipsOf @ ecosystem/service/account.ts', 'x @ ecosystem/routes.ts')),
    ).toEqual({
      file: 'ecosystem/service/account.ts',
      fn: 'membershipsOf',
    })
    expect(
      queryCallSite(
        stack(
          ' @ platform/service.ts',
          'withTransaction @ db.ts',
          'async createSite @ platform/service.ts',
        ),
      ),
    ).toEqual({ file: 'platform/service.ts', fn: 'createSite' })
    expect(queryCallSite(stack(' @ health/routes.ts'))).toEqual({
      file: 'health/routes.ts',
      fn: '<anonymous>',
    })
  })

  it('exempts the test files and the harness that seed facilities side by side as the owner', () => {
    expect(queryCallSite(stack(' @ sync/sync.pull.test.ts'))).toBeNull()
    expect(queryCallSite(stack('seedFacilityAccount @ sync/testHelpers.ts'))).toBeNull()
    expect(
      queryCallSite(stack('factsAt @ ecosystem/service/chart.ts', ' @ ecosystem/ecosystem.test.ts')),
    ).toEqual({
      file: 'ecosystem/service/chart.ts',
      fn: 'factsAt',
    })
  })

  it('allows exactly the listed tables for a listed caller', () => {
    const site = { file: 'auth/auth.ts', fn: 'findDeviceBearer' }
    expect(unlistedRlsAccess(site, ['facility_users'])).toEqual([])
    expect(unlistedRlsAccess(site, ['facility_users', 'entities'])).toEqual(['entities'])
    expect(unlistedRlsAccess({ file: 'auth/auth.ts', fn: 'somethingElse' }, ['facility_users'])).toEqual(
      ['facility_users'],
    )
  })

  it('recognises the tenant switch and the way back', () => {
    const sql = 'SELECT set_config($1, $2, true), set_config($3, $4, true)'
    expect(roleSwitch(sql, ['role', 'kenelafia_app', 'app.current_site', 's'])).toBe('enter')
    expect(roleSwitch(sql, ['role', 'none', 'app.current_site', ''])).toBe('leave')
    expect(roleSwitch(`SELECT set_config('app.current_site', $1, true)`, ['s'])).toBeNull()
    expect(roleSwitch('SET LOCAL ROLE kenelafia_app', [])).toBe('enter')
    expect(roleSwitch('RESET ROLE', [])).toBe('leave')
  })

  it.each(POOL_LEVEL_RLS_ACCESS.map((entry) => [`${entry.file}#${entry.fn}`, entry] as const))(
    '%s still names a function of its file, with a reason and a forced table',
    (_label, entry) => {
      const source = readFileSync(join(SRC, entry.file), 'utf8')
      expect(source).toMatch(new RegExp(`(?:function|const)\\s+${entry.fn}\\b`))
      expect(entry.reason.length).toBeGreaterThan(20)
      expect(entry.tables.length).toBeGreaterThan(0)
      for (const table of entry.tables) expect(FORCED_RLS_TABLES).toContain(table)
    },
  )
})
