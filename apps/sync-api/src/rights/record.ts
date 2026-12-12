/**
 * Merge-family scope for copy/erasure: root plus every record whose `mergedInto` chain ends there
 * (visits stay under the duplicate's id after a merge). Unreadable payloads are counted, never
 * skipped. Callers run inside `withTenant`.
 */
import type pg from 'pg'
import type { PayloadKeyring } from '../crypto/payloadCrypto.js'
import { decryptPayload } from '../crypto/payloadCrypto.js'
import { isUuidV4 } from '@kenelafia/api-contract'
import { rejoinPatientPayload } from '../crypto/identityVault.js'

const PAGE = 500

export interface RecordFamily {
  found: boolean
  /** Family ids, requested id first. */
  ids: string[]
  /** Non-zero ⇒ family may be incomplete (unreadable merge edges). */
  unreadablePatients: number
}

/**
 * Every Patient `mergedInto` on the site (incl. purged tombstones). No index — lives in the
 * encrypted payload — so this decrypts every Patient row. Callers decide if `unreadable` is OK.
 *
 * `tombstonesOnly` decrypts the deleted ones alone: a merge deletes the duplicate, so a reader that
 * starts from live records misses nothing and does not pay for the whole register.
 */
export async function readMergeParents(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
  opts: { tombstonesOnly?: boolean } = {},
): Promise<{ parentOf: Map<string, string | null>; unreadable: number }> {
  const parentOf = new Map<string, string | null>()
  let unreadable = 0
  let after: string | null = null
  for (;;) {
    const page: { id: string; payload: Record<string, unknown> }[] = (
      await client.query<{ id: string; payload: Record<string, unknown> }>(
        `SELECT id, payload FROM entities
          WHERE site_id = $1 AND entity_type = 'Patient' AND ($2::uuid IS NULL OR id > $2::uuid)
            ${opts.tombstonesOnly ? 'AND deleted_at IS NOT NULL' : ''}
          ORDER BY id
          LIMIT ${PAGE}`,
        [siteId, after],
      )
    ).rows
    if (page.length === 0) break
    for (const row of page) {
      try {
        const clear = decryptPayload(keyring, siteId, row.payload)
        const target = clear.mergedInto
        // Non-UUID `mergedInto` must not reach a `::uuid` cast (aborts the transaction).
        parentOf.set(row.id, typeof target === 'string' && isUuidV4(target) ? target : null)
      } catch {
        unreadable++
      }
    }
    after = page[page.length - 1].id
  }
  return { parentOf, unreadable }
}

/**
 * Merge-chain root (forest). Ids absent from `parentOf` are their own root.
 */
export function mergeRootOf(parentOf: ReadonlyMap<string, string | null>): (id: string) => string {
  const rootCache = new Map<string, string>()
  return (start: string): string => {
    const path: string[] = []
    const seen = new Set<string>()
    let current = start
    for (;;) {
      const cached = rootCache.get(current)
      if (cached !== undefined) {
        current = cached
        break
      }
      // Handmade push could cycle; stop rather than spin.
      if (seen.has(current)) break
      seen.add(current)
      path.push(current)
      const parent = parentOf.get(current)
      if (!parent) break
      current = parent
    }
    for (const node of path) rootCache.set(node, current)
    return current
  }
}

export interface MergeFamilies {
  /** The record a patient id stands for: itself, or the one that absorbed it. */
  survivorOf: (patientId: string) => string
  /** Every id the rows of these records may carry: their own and those of absorbed duplicates. */
  withDuplicates: (patientIds: readonly string[]) => string[]
}

/**
 * A merge deletes the duplicate and moves none of its rows. Read by one id only, the surviving
 * record answers half a history, and half a list of allergies, with nothing to show it.
 *
 * A merge that cannot be read stops the reader: what it returns would be short without saying so.
 */
export async function openMergeFamilies(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
): Promise<MergeFamilies> {
  const { parentOf, unreadable } = await readMergeParents(client, keyring, siteId, {
    tombstonesOnly: true,
  })
  if (unreadable > 0) {
    throw new Error(`Read refused: ${unreadable} deleted Patient row(s) do not decrypt`)
  }
  const survivorOf = mergeRootOf(parentOf)
  return {
    survivorOf,
    withDuplicates: (patientIds) => {
      const asked = new Set(patientIds)
      return [
        ...asked,
        ...[...parentOf.keys()].filter((id) => !asked.has(id) && asked.has(survivorOf(id))),
      ]
    },
  }
}

/** Every Patient id sharing `patientId`'s merge root. */
export async function resolveRecordFamily(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
  patientId: string,
): Promise<RecordFamily> {
  const exists = await client.query(
    `SELECT 1 FROM entities WHERE site_id = $1 AND entity_type = 'Patient' AND id = $2::uuid`,
    [siteId, patientId],
  )
  if (exists.rowCount === 0) return { found: false, ids: [], unreadablePatients: 0 }

  const { parentOf, unreadable } = await readMergeParents(client, keyring, siteId)
  const rootOf = mergeRootOf(parentOf)
  const root = rootOf(patientId)
  const family = new Set<string>([patientId])
  for (const id of parentOf.keys()) {
    if (rootOf(id) === root) family.add(id)
  }
  // Root may be unreadable/absent from the walk but still names the person.
  family.add(root)
  return { found: true, ids: [...family], unreadablePatients: unreadable }
}

export interface RecordRows {
  entities: { id: string; kind: string; payload: Record<string, unknown> }[]
  unreadableRows: number
}

/**
 * Non-purged family rows via `subject_id` (same index as erasure). Soft-deleted rows included —
 * they still hold data until retention strips them.
 */
export async function readRecordRows(
  client: pg.PoolClient,
  keyring: PayloadKeyring,
  siteId: string,
  familyIds: string[],
): Promise<RecordRows> {
  const entities: RecordRows['entities'] = []
  let unreadableRows = 0

  const { rows } = await client.query<{
    id: string
    entity_type: string
    payload: Record<string, unknown>
  }>(
    `SELECT id, entity_type, payload FROM entities
      WHERE site_id = $1 AND purged_at IS NULL AND subject_id = ANY($2::text[])
      ORDER BY entity_type, id`,
    [siteId, familyIds],
  )
  for (const row of rows) {
    try {
      const clear = decryptPayload(keyring, siteId, row.payload)
      entities.push({
        id: row.id,
        kind: row.entity_type,
        // Subject copy must rejoin the vault or it omits name/contacts.
        payload:
          row.entity_type === 'Patient'
            ? await rejoinPatientPayload(client, siteId, row.id, clear)
            : clear,
      })
    } catch {
      unreadableRows++
    }
  }

  return { entities, unreadableRows }
}
