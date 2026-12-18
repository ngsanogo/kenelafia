import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { createPool, runMigrations, databaseUrl, withTenant, withTransaction } from '../db/db.js'
import { requireDatabase } from '../test/support.js'
import { FORCED_RLS_TABLES } from './rlsScope.js'
import { RlsScopeViolation } from './rlsScopeGuard.js'
import { ensureSiteIdentity } from '../sites/siteIdentity.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

/**
 * Control-plane tables deliberately NOT under RLS. Every entry must carry its
 * justification; the sweep test also asserts each listed table still exists,
 * so the allowlist cannot silently rot.
 */
const RLS_ALLOWLIST: Record<string, string> = {
  devices: 'auth resolves token -> site BEFORE the tenant is known (see 001_schema.sql)',
  site_station_counters:
    'station numbers are allocated in the owner transaction that binds a workstation at sign-in, before any tenant is known (CAI-03)',
  revoked_device_tokens:
    'a revoked token is recognised before any tenant is known, exactly like a live one in devices (SEC-04)',
  platform_audit_log: 'platform-operator scope; site_id is nullable by design',
  login_attempts:
    'login runs BEFORE any tenant context exists (like devices); platform logins have no site (site_id = "")',
  person_memberships:
    'a person lists every organization before a tenant is chosen; the clinical rows stay in entities',
  patient_links:
    'one person spans establishments; the link is not the chart, and entities stay under RLS',
  chart_grants:
    'the patient authorizes one clinician across establishments; the grant is not a tenant row',
  chart_access_requests:
    'a clinician asks the patient from one establishment; the answer opens others, so the row spans tenants',
  person_bookings:
    'the account lists its bookings before a facility is chosen; the booking itself stays a tenant row',
  manage_links:
    'a patient opens a manage link before any facility is known: the token is the key that names it',
  facility_api_keys:
    'integration bearer lookup hashes the token then finds the site, before any tenant context exists (same reason as devices)',
  sales_leads:
    'a demo request arrives before its facility exists and only the operator reads it; site_id names the facility it became, the row stays the operator’s',
}

/**
 * The only privileges the tenant role holds on a table WITHOUT row-level security, column by
 * column. Without RLS nothing confines a tenant-role statement to its own site, so a table-level
 * write grant there is a cross-tenant write. A read is allowed only on a
 * table that names no site (reference vocabularies) or on the columns listed here.
 */
const NON_RLS_COLUMN_GRANTS: Record<string, { select: readonly string[]; update: readonly string[] }> = {
  devices: {
    // `accepted_changes` (ADR 0020): bumped by a push under `WHERE id AND site_id`, as `last_sync_at`.
    select: ['accepted_changes', 'id', 'label', 'last_sync_at', 'site_id'],
    update: ['accepted_changes', 'last_sync_at'],
  },
}

/** The predicate every tenant policy must carry, as `pg_policies` prints it. */
const TENANT_PREDICATE = "(site_id = current_setting('app.current_site'::text, true))"

/**
 * Tables whose rows with `site_id IS NULL` are shared reference data that every tenant may READ,
 * with their reason. Their only permissive policy is a SELECT on {@link SHARED_READ_PREDICATE}, and
 * the tenant role holds no write grant on them (checked below): a tenant that could write a global
 * row would change it for every facility.
 */
const SHARED_REFERENCE_TABLES: Record<string, string> = {
  concept_mapping:
    'curated code → OMOP crosswalk: global rows serve every facility, an override only its site; curation runs as the owner',
}
const SHARED_READ_PREDICATE =
  "((site_id IS NULL) OR (site_id = current_setting('app.current_site'::text, true)))"

/**
 * Catalog sweeps (forced RLS, site predicate, grants, views) plus SQL probes that policies fail
 * closed. Route-level isolation lives in sync.integration.test.ts.
 */
describe('tenant isolation (RLS, PostgreSQL integration)', () => {
  let pool: pg.Pool
  const siteA = `iso-a-${Date.now()}`
  const siteB = `iso-b-${Date.now()}`
  const patientA = randomUUID()
  const patientB = randomUUID()

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)

    // Superuser seed: only place two tenants can be written side by side.
    for (const [site, name] of [
      [siteA, 'Isolation A'],
      [siteB, 'Isolation B'],
    ] as const) {
      await pool.query(
        `INSERT INTO sites (id, name, code_prefix) VALUES ($1, $2, 'ISO') ON CONFLICT (id) DO NOTHING`,
        [site, name],
      )
    }
    for (const [site, id, family] of [
      [siteA, patientA, 'SecretA'],
      [siteB, patientB, 'SecretB'],
    ] as const) {
      await pool.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
         VALUES ($1, $2, 'Patient', $3, 1, '000000000000001:00001:iso')`,
        [id, site, JSON.stringify({ id, kind: 'Patient', familyName: family })],
      )
    }
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'iso-admin', 'Iso Admin', 'ItAdmin', $3)
       ON CONFLICT (site_id, user_id) DO NOTHING`,
      [siteA, randomUUID(), JSON.stringify({ salt: 's', hash: 'h', iterations: 1 })],
    )
  })

  afterAll(async () => {
    if (!pool) return
    for (const site of [siteA, siteB]) {
      await pool.query('DELETE FROM access_audit WHERE site_id = $1', [site])
      await pool.query('DELETE FROM facility_users WHERE site_id = $1', [site])
      await pool.query('DELETE FROM entities WHERE site_id = $1', [site])
      await pool.query('DELETE FROM sync_received WHERE site_id = $1', [site])
      await pool.query('DELETE FROM sync_review WHERE site_id = $1', [site])
      await pool.query('DELETE FROM site_sync_state WHERE site_id = $1', [site])
      await pool.query('DELETE FROM sites WHERE id = $1', [site])
    }
    await pool.end()
  })

  /**
   * Tenant-scoped tables: `site_id`, `*_site_id`, or FK to `sites`; includes partitions (`p`).
   */
  async function tenantScopedTables(): Promise<string[]> {
    const { rows } = await pool.query<{ table_name: string }>(
      `SELECT DISTINCT c.relname AS table_name
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
          AND (
            EXISTS (SELECT 1 FROM pg_attribute a
                     WHERE a.attrelid = c.oid AND NOT a.attisdropped AND a.attnum > 0
                       AND (a.attname = 'site_id' OR a.attname LIKE '%_site_id'))
            OR EXISTS (SELECT 1 FROM pg_constraint co
                        WHERE co.conrelid = c.oid AND co.contype = 'f'
                          AND co.confrelid = 'public.sites'::regclass)
          )
        ORDER BY c.relname`,
    )
    return rows.map((r) => r.table_name)
  }

  it('architectural sweep: every tenant table is under FORCED RLS, and every permissive policy names the site', async () => {
    const tables = await tenantScopedTables()
    expect(tables.length).toBeGreaterThan(0)

    const offenders: string[] = []
    for (const table of tables) {
      if (RLS_ALLOWLIST[table]) continue
      const meta = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = $1`,
        [table],
      )
      if (meta.rows[0]?.relrowsecurity !== true || meta.rows[0]?.relforcerowsecurity !== true) {
        offenders.push(`${table}: RLS not forced`)
        continue
      }
      // Permissive policies OR together; one `USING (true)` opens the whole table.
      const policies = await pool.query<{
        policyname: string
        permissive: string
        cmd: string
        qual: string | null
        with_check: string | null
      }>(
        `SELECT policyname, permissive, cmd, qual, with_check FROM pg_policies
          WHERE schemaname = 'public' AND tablename = $1`,
        [table],
      )
      const permissive = policies.rows.filter((p) => p.permissive === 'PERMISSIVE')
      if (permissive.length === 0) offenders.push(`${table}: no permissive tenant policy`)
      for (const policy of permissive) {
        const sharedRead =
          table in SHARED_REFERENCE_TABLES &&
          policy.cmd === 'SELECT' &&
          policy.qual === SHARED_READ_PREDICATE
        const reads = policy.cmd === 'INSERT' || policy.qual === TENANT_PREDICATE || sharedRead
        const writes =
          policy.cmd === 'SELECT' || policy.cmd === 'DELETE' || policy.with_check === TENANT_PREDICATE
        if (!reads || !writes)
          offenders.push(`${table}: policy ${policy.policyname} does not name the site`)
      }
    }
    expect(offenders).toEqual([])

    for (const listed of Object.keys(RLS_ALLOWLIST)) {
      expect(tables).toContain(listed)
    }
  })

  /**
   * A table without RLS confines nothing: a tenant-role statement there reaches every facility's
   * rows. The tenant role therefore holds no table-level write on any of them, and no read of a
   * site-bearing one beyond the columns `NON_RLS_COLUMN_GRANTS` names.
   */
  it('grant sweep: the tenant role writes no table without RLS, and reads only listed columns of one that names a site', async () => {
    const tenantTables = new Set(await tenantScopedTables())
    const { rows } = await pool.query<{ table_name: string; privilege_type: string }>(
      `SELECT g.table_name, g.privilege_type
         FROM information_schema.role_table_grants g
         JOIN pg_class c ON c.relname = g.table_name
         JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = g.table_schema
        WHERE g.grantee = 'kenelafia_app' AND g.table_schema = 'public'
          AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
        ORDER BY 1, 2`,
    )
    const offenders = rows
      .filter((g) => g.privilege_type !== 'SELECT' || tenantTables.has(g.table_name))
      .map((g) => `${g.table_name}: table-level ${g.privilege_type}`)

    const columns = await pool.query<{
      table_name: string
      column_name: string
      privilege_type: string
    }>(
      `SELECT cp.table_name, cp.column_name, cp.privilege_type
         FROM information_schema.column_privileges cp
         JOIN pg_class c ON c.relname = cp.table_name
         JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = cp.table_schema
        WHERE cp.grantee = 'kenelafia_app' AND cp.table_schema = 'public'
          AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
          AND NOT EXISTS (
            SELECT 1 FROM information_schema.role_table_grants t
             WHERE t.grantee = cp.grantee AND t.table_schema = cp.table_schema
               AND t.table_name = cp.table_name AND t.privilege_type = cp.privilege_type)
        ORDER BY 1, 2, 3`,
    )
    for (const grant of columns.rows) {
      const allowed = NON_RLS_COLUMN_GRANTS[grant.table_name]
      const listed =
        grant.privilege_type === 'SELECT'
          ? allowed?.select.includes(grant.column_name) === true || !tenantTables.has(grant.table_name)
          : grant.privilege_type === 'UPDATE' && allowed?.update.includes(grant.column_name) === true
      if (!listed) {
        offenders.push(`${grant.table_name}.${grant.column_name}: ${grant.privilege_type}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('shared reference tables: the tenant role reads them and writes none of their rows', async () => {
    const { rows } = await pool.query<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
        WHERE grantee = 'kenelafia_app' AND table_schema = 'public'
          AND table_name = ANY($1::text[]) AND privilege_type <> 'SELECT'
        ORDER BY 1, 2`,
      [Object.keys(SHARED_REFERENCE_TABLES)],
    )
    expect(rows.map((r) => `${r.table_name}: ${r.privilege_type}`)).toEqual([])
  })

  it('outside public, the tenant role holds no privilege on a table that names a site', async () => {
    // Non-public schemas use owner or dedicated roles; tenant grants on site-keyed tables bypass RLS.
    const { rows } = await pool.query<{ schema: string; table_name: string; privilege_type: string }>(
      `SELECT g.table_schema AS schema, g.table_name, g.privilege_type
         FROM information_schema.role_table_grants g
        WHERE g.grantee = 'kenelafia_app'
          AND g.table_schema NOT IN ('public', 'pg_catalog', 'information_schema')
          AND EXISTS (
            SELECT 1 FROM information_schema.columns c
             WHERE c.table_schema = g.table_schema AND c.table_name = g.table_name
               AND c.column_name = 'site_id')
        ORDER BY 1, 2, 3`,
    )
    expect(rows.map((r) => `${r.schema}.${r.table_name}: ${r.privilege_type}`)).toEqual([])
  })

  /**
   * `security_invoker` views only; materialized views and extension-owned objects are excluded.
   */
  it('view sweep: nothing the tenant role can read is a view that bypasses RLS', async () => {
    const { rows } = await pool.query<{ relname: string; relkind: string; options: string[] | null }>(
      `SELECT c.relname, c.relkind, c.reloptions AS options
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
          AND has_table_privilege('kenelafia_app', c.oid, 'SELECT')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                           WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                             AND d.deptype = 'e')`,
    )
    const offenders = rows
      .filter(
        (v) =>
          v.relkind === 'm' || !(v.options ?? []).some((o) => /^security_invoker=(true|on|1)$/i.test(o)),
      )
      .map((v) => v.relname)
    expect(offenders).toEqual([])
  })

  it('the RLS-scope guard watches exactly the tables the catalog forces', async () => {
    const { rows } = await pool.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'identity') AND c.relforcerowsecurity ORDER BY c.relname`,
    )
    expect([...FORCED_RLS_TABLES].sort()).toEqual(rows.map((r) => r.relname))
  })

  it('the RLS-scope guard refuses a tenant helper run as the owner, and lets it run as the tenant', async () => {
    await expect(
      withTransaction(pool, (client) => ensureSiteIdentity(client, siteA)),
    ).rejects.toBeInstanceOf(RlsScopeViolation)
    await expect(
      withTenant(pool, siteA, (client) => ensureSiteIdentity(client, siteA)),
    ).resolves.toMatchObject({ siteEpoch: expect.any(String) })
  })

  it('fail-closed: without tenant context the app role sees no rows at all', async () => {
    const total = await pool.query<{ n: number }>(
      'SELECT COUNT(*)::int AS n FROM entities WHERE site_id = ANY($1)',
      [[siteA, siteB]],
    )
    expect(total.rows[0]?.n).toBe(2)

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL ROLE kenelafia_app')
      for (const table of ['entities', 'facility_users', 'access_audit']) {
        const res = await client.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`)
        expect(res.rows[0]?.n).toBe(0)
      }
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  })

  it('cross-tenant read is blocked at SQL level, even without a WHERE clause', async () => {
    const asA = await withTenant(pool, siteA, (client) =>
      client.query<{ id: string }>(`SELECT id FROM entities`),
    )
    expect(asA.rows.map((r) => r.id)).toEqual([patientA])

    const asB = await withTenant(pool, siteB, (client) =>
      client.query<{ id: string }>(`SELECT id FROM entities`),
    )
    expect(asB.rows.map((r) => r.id)).toEqual([patientB])

    const credsAsB = await withTenant(pool, siteB, (client) =>
      client.query('SELECT user_id FROM facility_users'),
    )
    expect(credsAsB.rows).toEqual([])
  })

  it('cross-tenant write is rejected by WITH CHECK (spoofed site_id)', async () => {
    await expect(
      withTenant(pool, siteA, (client) =>
        client.query(
          `INSERT INTO access_audit (id, site_id, device_id, user_id, action, at)
           VALUES ($1, $2, $3, $4, 'record.read', now())`,
          [randomUUID(), siteB, randomUUID(), randomUUID()],
        ),
      ),
    ).rejects.toThrow(/row-level security/)

    await expect(
      withTenant(pool, siteA, (client) =>
        client.query(
          `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc)
           VALUES ($1, $2, 'Patient', '{}', 1, '000000000000002:00001:iso')`,
          [randomUUID(), siteB],
        ),
      ),
    ).rejects.toThrow(/row-level security/)
  })

  it('cross-tenant UPDATE and DELETE touch zero rows', async () => {
    const upd = await withTenant(pool, siteB, (client) =>
      client.query(`UPDATE entities SET version = version + 1 WHERE id = $1 AND site_id = $2`, [
        patientA,
        siteA,
      ]),
    )
    expect(upd.rowCount).toBe(0)

    const del = await withTenant(pool, siteB, (client) =>
      client.query(`DELETE FROM entities WHERE id = $1 AND site_id = $2`, [patientA, siteA]),
    )
    expect(del.rowCount).toBe(0)

    const intact = await pool.query<{ version: number }>('SELECT version FROM entities WHERE id = $1', [
      patientA,
    ])
    expect(intact.rows[0]?.version).toBe(1)
  })

  /**
   * Primary key is `(site_id, change_id)` so client-chosen ids cannot collide across tenants at the
   * schema level (RLS alone hid duplicates but global uniqueness broke batches and review parking).
   */
  it('two tenants can mint the SAME change_id without colliding', async () => {
    const sharedChangeId = randomUUID()
    const entityId = randomUUID()

    const record = (site: string) =>
      withTenant(pool, site, (client) =>
        client.query(
          `INSERT INTO sync_received (change_id, site_id, device_id, entity_type, entity_id, outcome, payload_hash)
           VALUES ($1, $2, $3, 'Patient', $4, 'applied', 'hash')`,
          [sharedChangeId, site, randomUUID(), entityId],
        ),
      )

    await expect(record(siteA)).resolves.toBeDefined()
    await expect(record(siteB)).resolves.toBeDefined()

    const both = await pool.query('SELECT site_id FROM sync_received WHERE change_id = $1', [
      sharedChangeId,
    ])
    expect(both.rowCount).toBe(2)
  })

  it('the review queue parks the same change_id for two tenants', async () => {
    const sharedChangeId = randomUUID()

    const park = (site: string) =>
      withTenant(pool, site, (client) =>
        client.query(
          `INSERT INTO sync_review (change_id, site_id, device_id, reason, payload)
           VALUES ($1, $2, $3, 'clinical_inplace_update', '{}'::jsonb)
           ON CONFLICT (site_id, change_id) DO NOTHING`,
          [sharedChangeId, site, randomUUID()],
        ),
      )

    await park(siteA)
    await park(siteB)

    const parked = await pool.query('SELECT site_id FROM sync_review WHERE change_id = $1', [
      sharedChangeId,
    ])
    expect(parked.rowCount).toBe(2)
  })

  /**
   * Tenant role must not run DDL; each probe uses its own SAVEPOINT so one refusal does not abort
   * the transaction.
   */
  it('tenant role cannot CREATE, DROP or create TEMPORARY tables (DDL denied)', async () => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL ROLE kenelafia_app')
      await client.query(`SELECT set_config('app.current_site', $1, true)`, [siteA])
      await client.query('SAVEPOINT ddl_create')
      await expect(client.query('CREATE TABLE kenelafia_ddl_probe (id int)')).rejects.toThrow(
        /permission denied|must be owner/i,
      )
      await client.query('ROLLBACK TO SAVEPOINT ddl_create')
      await client.query('SAVEPOINT ddl_drop')
      await expect(client.query('DROP TABLE IF EXISTS entities')).rejects.toThrow(
        /must be owner|permission denied/i,
      )
      await client.query('ROLLBACK TO SAVEPOINT ddl_drop')
      await client.query('SAVEPOINT ddl_temp')
      await expect(client.query('CREATE TEMP TABLE kenelafia_temp_probe (id int)')).rejects.toThrow(
        /permission denied/i,
      )
      await client.query('ROLLBACK TO SAVEPOINT ddl_temp')
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  })
})
