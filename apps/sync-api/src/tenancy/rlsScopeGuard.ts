/**
 * Test-only: wraps `Pool.prototype.query` (always owner, autocommit) and code-acquired
 * `Client.prototype.query` (checked until `withTenant` / `asTenant` sets the app role). Unlisted
 * forced-RLS tables throw before PostgreSQL. Test files and harness seeding are exempt.
 */
import pg from 'pg'
import { forcedRlsTablesIn, queryCallSite, unlistedRlsAccess } from './rlsScope.js'

const TENANT_SCOPED = Symbol('rlsScope.tenantScoped')
const CODE_ACQUIRED = Symbol('rlsScope.codeAcquired')
const INSTALLED = Symbol.for('kenelafia.rlsScopeGuard')

type GuardedClient = pg.Client & { [TENANT_SCOPED]?: boolean; [CODE_ACQUIRED]?: boolean }

function sqlOf(query: unknown): string | null {
  if (typeof query === 'string') return query
  if (query && typeof query === 'object' && typeof (query as { text?: unknown }).text === 'string') {
    return (query as { text: string }).text
  }
  return null
}

function valuesOf(query: unknown, values: unknown): unknown[] {
  if (Array.isArray(values)) return values
  if (query && typeof query === 'object' && Array.isArray((query as { values?: unknown }).values)) {
    return (query as { values: unknown[] }).values
  }
  return []
}

/** The tenant-role switch `withTenant` / `asTenant` issue, or a hand-written `SET LOCAL ROLE`. */
export function roleSwitch(sql: string, values: readonly unknown[]): 'enter' | 'leave' | null {
  if (/\bSET\s+(?:LOCAL\s+)?ROLE\s+kenelafia_app\b/i.test(sql)) return 'enter'
  if (/\b(?:RESET\s+ROLE|SET\s+(?:LOCAL\s+)?ROLE\s+NONE)\b/i.test(sql)) return 'leave'
  if (!/\bset_config\s*\(/i.test(sql)) return null
  const at = values.indexOf('role')
  if (at < 0) return null
  if (values[at + 1] === 'kenelafia_app') return 'enter'
  if (values[at + 1] === 'none') return 'leave'
  return null
}

function endsTransaction(sql: string): boolean {
  const trimmed = sql.trim()
  const withoutSemi = trimmed.endsWith(';') ? trimmed.slice(0, -1).trimEnd() : trimmed
  const upper = withoutSemi.toUpperCase()
  return upper === 'COMMIT' || upper === 'ROLLBACK' || upper === 'END'
}

/** Thrown at the offending call, so the suite that reaches it names the file and the function. */
export class RlsScopeViolation extends Error {
  constructor(file: string, fn: string, tables: readonly string[]) {
    super(
      `${file}#${fn} queries ${tables.join(', ')} outside a tenant transaction. A forced-RLS table ` +
        'read on the pool runs as the database owner and sees every facility. Run it inside ' +
        '`withTenant(pool, siteId, …)` (or `asTenant` within an owner transaction), or — when no ' +
        'site can be named before the query runs — add it to POOL_LEVEL_RLS_ACCESS in ' +
        'src/rlsScope.ts with its reason.',
    )
    this.name = 'RlsScopeViolation'
  }
}

function check(sql: string | null): void {
  if (!sql) return
  const tables = forcedRlsTablesIn(sql)
  if (tables.length === 0) return
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 60
  const stack = new Error().stack ?? ''
  Error.stackTraceLimit = limit
  const site = queryCallSite(stack)
  if (!site) return
  const unlisted = unlistedRlsAccess(site, tables)
  if (unlisted.length > 0) throw new RlsScopeViolation(site.file, site.fn, unlisted)
}

export function installRlsScopeGuard(): void {
  const registry = globalThis as { [INSTALLED]?: boolean }
  if (registry[INSTALLED]) return
  registry[INSTALLED] = true

  const poolProto = pg.Pool.prototype as unknown as {
    query: (...args: unknown[]) => unknown
    connect: (...args: unknown[]) => unknown
  }
  const poolQuery = poolProto.query
  poolProto.query = function guardedPoolQuery(this: unknown, ...args: unknown[]) {
    check(sqlOf(args[0]))
    return poolQuery.apply(this, args)
  }

  const poolConnect = poolProto.connect
  poolProto.connect = function guardedConnect(this: unknown, ...args: unknown[]) {
    const callback = args[0]
    if (typeof callback === 'function') {
      return poolConnect.call(this, (err: unknown, client: GuardedClient | undefined, done: unknown) => {
        if (client) {
          client[CODE_ACQUIRED] = false
          client[TENANT_SCOPED] = false
        }
        ;(callback as (...a: unknown[]) => void)(err, client, done)
      })
    }
    return (poolConnect.call(this) as Promise<GuardedClient>).then((client) => {
      client[CODE_ACQUIRED] = true
      client[TENANT_SCOPED] = false
      return client
    })
  }

  const clientProto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown }
  const clientQuery = clientProto.query
  clientProto.query = function guardedClientQuery(this: GuardedClient, ...args: unknown[]) {
    if (this[CODE_ACQUIRED]) {
      const sql = sqlOf(args[0])
      if (sql) {
        const switched = roleSwitch(sql, valuesOf(args[0], args[1]))
        if (switched) this[TENANT_SCOPED] = switched === 'enter'
        else if (endsTransaction(sql)) this[TENANT_SCOPED] = false
        else if (!this[TENANT_SCOPED]) check(sql)
      }
    }
    return clientQuery.apply(this, args)
  }
}
