import type { DBCore, DBCoreTable, Middleware } from 'dexie'
import type { Permission } from '@kenelafia/api-contract'
import type { ReadGuard } from '@/auth/readGuard'
import { ENTITY_READ_PERMISSION } from '@/repo/sealOptions'
import { ENTITY_TABLE, type KenelafiaDB } from './schema'

/**
 * Read authorization enforced in the database layer — the browser-side counterpart of the
 * PostgreSQL RLS that protects the server (apps/sync-api/migrations).
 *
 * Dexie funnels every read — `get`, `toArray`, `where`, `each`, `filter`, `count`, cursors —
 * through the five DBCore methods wrapped below, so enforcing here (rather than per call site)
 * is the one version of this control new code cannot bypass by accident.
 *
 * Writes are not guarded here: they carry their own RBAC through `WriteContext`
 * (`assertPermission` at the write sites), and every write path already reads through `get`.
 *
 * This runs in the browser, where the signed-in user holds the DEK and devtools, so it enforces
 * need-to-know for honest users and stops modules from over-fetching — it is not a boundary
 * against a hostile signed-in user. That boundary is the server; see `auth/readGuard.ts`.
 */
/**
 * Table → permission required to read it. A table ABSENT from this map passes through.
 *
 * The `null` entries of `ENTITY_READ_PERMISSION` (non-PHI: form templates, stock, user profiles)
 * are filtered out rather than carried as `null` values, so the declared type does not lie.
 */
/**
 * Guarded tables that are not syncable entities, so they never appear in `ENTITY_TABLE` and the
 * derived map below cannot reach them — yet they still hold PHI a direct query must not bypass.
 *
 * `attachmentBlobs` carries the raw imaging/scan bytes, kept out of the change-log and
 * `ENTITY_TABLE` on purpose, and needs the same `clinical:read` as the Attachment metadata
 * (`sealOptions`). The bytes are a DEK-sealed envelope, so this guards even the ciphertext read;
 * the DEK stays a separate, weaker control.
 */
const NON_ENTITY_TABLE_READ_PERMISSION: Readonly<Record<string, Permission>> = {
  attachmentBlobs: ENTITY_READ_PERMISSION.Attachment,
}

export const TABLE_READ_PERMISSION: Readonly<Record<string, Permission>> = {
  ...Object.fromEntries(
    Object.entries(ENTITY_READ_PERMISSION)
      .filter((entry): entry is [string, Permission] => entry[1] !== null)
      .map(([kind, permission]) => [ENTITY_TABLE[kind as keyof typeof ENTITY_TABLE], permission]),
  ),
  ...NON_ENTITY_TABLE_READ_PERMISSION,
}

function guardTable(table: DBCoreTable, permission: Permission, guard: ReadGuard): DBCoreTable {
  const assert = () => guard.assert(permission)
  return {
    ...table,
    get: (req) => {
      assert()
      return table.get(req)
    },
    getMany: (req) => {
      assert()
      return table.getMany(req)
    },
    query: (req) => {
      assert()
      return table.query(req)
    },
    openCursor: (req) => {
      assert()
      return table.openCursor(req)
    },
    count: (req) => {
      assert()
      return table.count(req)
    },
  }
}

function readGuardMiddleware(guard: ReadGuard): Middleware<DBCore> {
  return {
    stack: 'dbcore',
    name: 'kenelafiaReadGuard',
    create(down) {
      return {
        ...down,
        table(name: string) {
          const table = down.table(name)
          const permission = TABLE_READ_PERMISSION[name]
          // Tables with no read permission (changeLog, outbox, singletons…) pass through: they
          // hold no PHI of their own, and the sync engine must drain them with no session open.
          return permission ? guardTable(table, permission, guard) : table
        },
      }
    },
  }
}

/**
 * Arms database-layer read authorization.
 *
 * Must be called before `db.open()`: Dexie freezes its DBCore stack once the database opens, so
 * a middleware registered afterwards installs cleanly but silently guards nothing, and most
 * tests would still pass. Only a raw-query test (`readGuardMiddleware.test.ts`) catches that.
 */
export function installReadGuard(db: KenelafiaDB, guard: ReadGuard): void {
  if (db.isOpen()) {
    throw new Error(
      'installReadGuard: the database is already open — Dexie would ignore the middleware (inert guard).',
    )
  }
  db.use(readGuardMiddleware(guard))
}
