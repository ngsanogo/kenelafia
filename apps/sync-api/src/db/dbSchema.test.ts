import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { DEFAULT_SITE_SECURITY } from '@kenelafia/api-contract'
import { createPool, databaseUrl, runMigrations } from './db.js'
import { requireDatabase } from '../test/support.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()

/**
 * Architectural sweep: no index may be a leading prefix of another index on the
 * same table.
 *
 * Such an index is dead weight — the planner can always use the wider one
 * instead — but it is still maintained on every insert and update. Nothing about
 * a migration makes this visible: the redundant index is created successfully,
 * queries stay correct, and only writes quietly pay for it. So we let the
 * catalog say it, on every run, instead of hoping a reviewer spots it.
 *
 * Deliberately narrow, to stay trustworthy:
 *  - PARTIAL indexes (indpred) are excluded on both sides. A partial index
 *    subsumes nothing, and nothing subsumes it.
 *  - EXPRESSION indexes (indexprs) are excluded — their columns are not plain
 *    attribute numbers, so a prefix comparison would be meaningless.
 *  - UNIQUE indexes are never reported as redundant: they enforce a constraint,
 *    not just a lookup path.
 *  - Only STRICT prefixes are reported. Two indexes on exactly the same columns
 *    are a different (and rarer) problem this sweep does not claim to catch.
 */
const REDUNDANT_INDEX_SWEEP = `
  SELECT ai.relname AS redundant, bi.relname AS covered_by, t.relname AS table_name
    FROM pg_index a
    JOIN pg_index b ON a.indrelid = b.indrelid AND a.indexrelid <> b.indexrelid
    JOIN pg_class ai ON ai.oid = a.indexrelid
    JOIN pg_class bi ON bi.oid = b.indexrelid
    JOIN pg_class t ON t.oid = a.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
   WHERE n.nspname = 'public'
     AND a.indpred IS NULL AND b.indpred IS NULL
     AND a.indexprs IS NULL AND b.indexprs IS NULL
     AND NOT a.indisunique
     AND array_length(string_to_array(a.indkey::text, ' '), 1)
       < array_length(string_to_array(b.indkey::text, ' '), 1)
     AND (string_to_array(b.indkey::text, ' '))[
           1:array_length(string_to_array(a.indkey::text, ' '), 1)
         ] = string_to_array(a.indkey::text, ' ')
   ORDER BY 1`

describe('schema shape', () => {
  let pool: pg.Pool

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
  })

  afterAll(async () => {
    if (pool) await pool.end()
  })

  it('has no index that a wider index already covers', async () => {
    const { rows } = await pool.query<{
      redundant: string
      covered_by: string
      table_name: string
    }>(REDUNDANT_INDEX_SWEEP)
    // Named rather than counted: a failure should say which index to drop.
    expect(rows.map((r) => `${r.table_name}.${r.redundant} (covered by ${r.covered_by})`)).toEqual([])
  })

  it('sweep still understands the catalog it queries', async () => {
    // Guards the guard. If a future PostgreSQL changes indkey's shape, or the
    // query silently stops matching anything, the sweep above would pass by
    // returning nothing at all — a green that means "I found no problem" and a
    // green that means "I can no longer look" are indistinguishable. Rebuilding
    // a known-redundant pair proves it can still see one.
    await pool.query('CREATE TABLE IF NOT EXISTS sweep_probe (a int, b int, c int)')
    try {
      await pool.query('CREATE INDEX sweep_probe_ab ON sweep_probe (a, b)')
      await pool.query('CREATE INDEX sweep_probe_abc ON sweep_probe (a, b, c)')
      const { rows } = await pool.query<{ redundant: string }>(REDUNDANT_INDEX_SWEEP)
      expect(rows.map((r) => r.redundant)).toContain('sweep_probe_ab')
    } finally {
      await pool.query('DROP TABLE IF EXISTS sweep_probe')
    }
  })

  it('sites.security_settings defaults to DEFAULT_SITE_SECURITY when the column is omitted', async () => {
    // An INSERT that forgets the column must not reopen the weaker 001 default (MFA off).
    const id = `test-sec-default-${Date.now()}`
    try {
      await pool.query(`INSERT INTO sites (id, name, code_prefix) VALUES ($1, $2, $3)`, [
        id,
        'Default Security',
        'DSC',
      ])
      const { rows } = await pool.query<{ security_settings: unknown }>(
        'SELECT security_settings FROM sites WHERE id = $1',
        [id],
      )
      expect(rows[0]?.security_settings).toEqual(DEFAULT_SITE_SECURITY)
    } finally {
      await pool.query('DELETE FROM sites WHERE id = $1', [id])
    }
  })
})

// ---------------------------------------------------------------------------
// Schema ⇄ code coherence
// ---------------------------------------------------------------------------

/**
 * The persisted schema (`migrations/`) and the code's view of it are two truths reconciled only by
 * reviewer vigilance. A column renamed by a migration, or one the contract believes is optional
 * while SQL declares it `NOT NULL`, stays invisible until real data reveals it — and on a health
 * record that means a corrective data migration, the most expensive operation there is.
 *
 * The obvious remedy — a hand-maintained table of "column ⇄ expected type" next to the contract —
 * is the failure mode this repository has already paid for twice (a guard scoped by
 * a hand-written list never looks where nobody added an entry). Both passes below therefore DERIVE
 * their scope from the code itself, and both print what they swept so a shrinking scope is visible
 * rather than silent.
 */
const SOURCE_FILES = execFileSync('git', ['ls-files', 'apps/sync-api/src'], {
  cwd: join(dirname(fileURLToPath(import.meta.url)), '../../../..'),
  encoding: 'utf8',
})
  .split('\n')
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('test/support.ts'))

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..')

interface QuerySite {
  file: string
  sql: string
  /** The `query<{…}>` type argument verbatim, when the call site declares one. */
  shape: string | null
}

/**
 * Field name → declared type, from a `query<{…}>` type argument.
 *
 * Fields are separated by `;` OR by a newline, and both spellings are in use here. Collapsing the
 * whitespace first and splitting on `;` alone looks equivalent and is not: it makes one capture
 * swallow every following field, so a `| null` anywhere in the shape marks all of its predecessors
 * nullable, which would mostly report the parser's own bug rather than the code being checked.
 */
function parseRowShape(shape: string): Map<string, string> {
  const fields = new Map<string, string>()
  for (const part of shape.split(/[;\n]/)) {
    const m = /^\s*(\w+)\s*:\s*(.+?)\s*$/.exec(part)
    if (m) fields.set(m[1], m[2])
  }
  return fields
}

/**
 * Every `.query(…)` call in production code whose SQL is a plain literal.
 *
 * Statements built by interpolation (`SET LOCAL ROLE ${TENANT_ROLE}`) cannot be swept and are
 * counted separately — a skip that is reported is a known limit; a skip that is silent is a lie.
 */
function collectQuerySites(): { sites: QuerySite[]; interpolated: number } {
  const sites: QuerySite[] = []
  let interpolated = 0
  for (const file of SOURCE_FILES) {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8')
    for (const m of text.matchAll(/\.query(<\{([^}]*)\}>)?\(\s*(`[^`]*`|'[^']*')/gs)) {
      const literal = m[3]
      if (literal.includes('${')) {
        interpolated++
        continue
      }
      sites.push({
        file,
        sql: literal.slice(1, -1).trim(),
        shape: m[2] ?? null,
      })
    }
  }
  return { sites, interpolated }
}

/**
 * Compare each declared row shape against the catalog's nullability.
 *
 * Extracted so the probe below can drive THIS function rather than a copy of it: a guard proven by
 * a re-implementation of itself proves only that the re-implementation works.
 */
function compareShapesToCatalog(
  sites: QuerySite[],
  nullable: Map<string, boolean>,
): { divergences: string[]; compared: number } {
  const divergences: string[] = []
  let compared = 0

  for (const site of sites) {
    if (!site.shape) continue
    const flat = site.sql.replace(/\s+/g, ' ')
    // Only a plain column list from a single table can be mapped back to catalog columns.
    // Expressions, aliases and joins are out of scope and simply not counted.
    const select = /^SELECT\s+(.+?)\s+FROM\s+([a-z_]+)\b/i.exec(flat)
    if (!select) continue
    const columns = select[1].split(',').map((c) => c.trim())
    if (columns.some((c) => /[()*]| as | \|\| /i.test(c))) continue
    const table = select[2]
    const shape = parseRowShape(site.shape)

    for (const column of columns) {
      const catalogNullable = nullable.get(`${table}.${column}`)
      if (catalogNullable === undefined) continue // not a base-table column (view, CTE…)
      const declared = shape.get(column)
      if (declared === undefined) continue
      // A query that narrows the column itself makes a non-null declaration correct — derived from
      // the SQL, not from an exemption list.
      const narrowed = new RegExp(`\\b${column}\\s+IS\\s+NOT\\s+NULL`, 'i').test(flat)
      const declaredNullable = /\|\s*(null|undefined)\b/.test(declared)
      compared++

      if (catalogNullable && !narrowed && !declaredNullable) {
        divergences.push(
          `${site.file}: ${table}.${column} is NULLABLE in the schema but declared \`${declared}\` — a null would be read as a value`,
        )
      }
      if (!catalogNullable && declaredNullable) {
        divergences.push(
          `${site.file}: ${table}.${column} is NOT NULL in the schema but declared \`${declared}\` — dead null-handling built on a false premise`,
        )
      }
    }
  }
  return { divergences, compared }
}

/**
 * Coverage ratchets. Printing the swept count would be ignorable (and `no-console` forbids it in
 * tests); asserting it means a refactor that moves SQL behind a helper — quietly reducing what
 * these passes check — FAILS instead of passing with a smaller number. Lowering either figure is
 * therefore a deliberate act, visible in the diff, with a reason.
 */
const MIN_PREPARED_STATEMENTS = 99
const MIN_COLUMNS_COMPARED = 83

/** Statement kinds PostgreSQL accepts in `PREPARE`. Anything else is reported, never hidden. */
const PREPARABLE = /^\s*(SELECT|INSERT|UPDATE|DELETE|VALUES|WITH)\b/i

describe('schema ⇄ code coherence', () => {
  let pool: pg.Pool
  /** One dedicated connection: prepared statements are SESSION-scoped, so a pool would prepare on
   * one backend and deallocate on another. */
  let client: pg.PoolClient

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB
    pool = createPool()
    await requireDatabase(pool)
    await runMigrations(pool)
    client = await pool.connect()
  })

  afterAll(async () => {
    if (client) client.release()
    if (pool) await pool.end()
  })

  it('every SQL statement in the code still resolves against the migrated schema', async () => {
    const { sites, interpolated } = collectQuerySites()
    expect(sites.length, 'no SQL extracted — the sweep has gone blind').toBeGreaterThan(50)

    const failures: string[] = []
    let prepared = 0
    let otherKind = 0

    for (const [i, site] of sites.entries()) {
      if (!PREPARABLE.test(site.sql)) {
        otherKind++
        continue
      }
      const name = `kl_schema_probe_${i}`
      try {
        // PREPARE resolves table names, column names and expression types WITHOUT executing
        // anything: no row is read, no row is written, and a statement naming a column the
        // migrations no longer create cannot be prepared at all.
        await client.query(`PREPARE ${name} AS ${site.sql}`)
        await client.query(`DEALLOCATE ${name}`)
        prepared++
      } catch (err) {
        failures.push(
          `${site.file}: ${(err as Error).message}\n    ${site.sql.replace(/\s+/g, ' ').slice(0, 120)}`,
        )
      }
    }

    expect(failures).toEqual([])
    expect(
      prepared,
      `only ${prepared} statement(s) prepared (${otherKind} not preparable by kind, ${interpolated} interpolated) — coverage has shrunk`,
    ).toBeGreaterThanOrEqual(MIN_PREPARED_STATEMENTS)
  })

  it('the prepare sweep still detects a statement the schema cannot satisfy', async () => {
    // Guards the guard, same reasoning as the index sweep above: a pass that means "every statement
    // resolves" and a pass that means "I no longer know how to look" are indistinguishable.
    await expect(
      client.query('PREPARE kl_schema_probe_negative AS SELECT no_such_column FROM entities'),
    ).rejects.toThrow(/no_such_column/)
  })

  it('declared row shapes agree with the catalog on nullability', async () => {
    const { rows: catalog } = await client.query<{
      table_name: string
      column_name: string
      is_nullable: string
      data_type: string
    }>(
      `SELECT table_name, column_name, is_nullable, data_type
         FROM information_schema.columns
        WHERE table_schema = 'public'`,
    )
    const nullable = new Map(
      catalog.map((c) => [`${c.table_name}.${c.column_name}`, c.is_nullable === 'YES']),
    )

    const { sites } = collectQuerySites()
    const { divergences, compared } = compareShapesToCatalog(sites, nullable)

    // Named, never counted: a failure must say which column to fix, like the index sweep.
    expect(divergences).toEqual([])
    expect(
      compared,
      `only ${compared} column reference(s) compared — the mapping has gone blind or coverage shrank`,
    ).toBeGreaterThanOrEqual(MIN_COLUMNS_COMPARED)
  })

  it('the nullability comparison still detects a disagreement, in both directions', async () => {
    // Guards the guard, and drives the SHIPPED `compareShapesToCatalog` rather than a copy of it.
    // A probe table gives one nullable and one NOT NULL column; two fabricated call sites then lie
    // about each, and the comparison must name both. Proving only the "finds nothing" direction
    // would pass just as well on a comparison that can no longer see anything at all.
    await client.query('CREATE TABLE IF NOT EXISTS nullability_probe (id uuid NOT NULL, note text)')
    try {
      const { rows } = await client.query<{ column_name: string; is_nullable: string }>(
        `SELECT column_name, is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'nullability_probe'`,
      )
      const nullable = new Map(
        rows.map((r) => [`nullability_probe.${r.column_name}`, r.is_nullable === 'YES']),
      )
      expect(nullable.get('nullability_probe.note'), 'catalog stopped reporting nullability').toBe(true)
      expect(nullable.get('nullability_probe.id')).toBe(false)

      const { divergences, compared } = compareShapesToCatalog(
        [
          {
            file: 'probe.ts',
            sql: 'SELECT note FROM nullability_probe',
            shape: 'note: string',
          },
          {
            file: 'probe.ts',
            sql: 'SELECT id FROM nullability_probe',
            shape: 'id: string | null',
          },
          // The narrowing branch: the SAME lie is correct when the query filters the null away.
          {
            file: 'probe.ts',
            sql: 'SELECT note FROM nullability_probe WHERE note IS NOT NULL',
            shape: 'note: string',
          },
        ],
        nullable,
      )
      expect(compared).toBe(3)
      expect(divergences).toHaveLength(2)
      expect(divergences[0]).toMatch(/note is NULLABLE .* declared `string`/)
      expect(divergences[1]).toMatch(/id is NOT NULL .* declared `string \| null`/)
    } finally {
      await client.query('DROP TABLE IF EXISTS nullability_probe')
    }
  })
})
