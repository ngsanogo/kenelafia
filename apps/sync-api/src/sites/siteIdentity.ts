import type pg from 'pg'
import type { ServerIdentity } from '@kenelafia/api-contract'

/**
 * Server side of the instance-identity check — see `packages/api-contract/src/serverIdentity.ts`
 * for what the two numbers mean and why one of them is not enough.
 *
 * Reads and writes `site_sync_state`. Deliberately a table of its own: the
 * application role holds only SELECT on `sites`, so incrementing a column there would be refused
 * under `SET LOCAL ROLE kenelafia_app`.
 */

/**
 * The site's identity, creating it on first contact.
 *
 * `ON CONFLICT DO NOTHING` followed by a SELECT rather than `RETURNING`: two devices enrolling at
 * the same instant must converge on ONE epoch, and the loser of the race needs to read the winner's
 * value rather than mint a second one.
 *
 * Takes the TENANT client (`withTenant`), never the pool: `site_sync_state` is under forced RLS, and
 * a pool-level call would read and write it as the owner, past every policy.
 */
export async function ensureSiteIdentity(
  client: pg.PoolClient,
  siteId: string,
): Promise<ServerIdentity> {
  await client.query(
    'INSERT INTO site_sync_state (site_id) VALUES ($1) ON CONFLICT (site_id) DO NOTHING',
    [siteId],
  )
  const { rows } = await client.query<{ epoch: string; accepted_changes: string }>(
    'SELECT epoch, accepted_changes FROM site_sync_state WHERE site_id = $1',
    [siteId],
  )
  const row = rows[0]
  if (!row) {
    // The INSERT above cannot have been a no-op unless the row exists, so an empty SELECT means the
    // tenant context does not match the site — a caller bug. Fail loudly: returning a fabricated
    // identity would make every workstation believe the server had been replaced.
    throw new Error(`site_sync_state not found for ${siteId} (inconsistent tenant context?)`)
  }
  return { siteEpoch: row.epoch, acceptedChanges: Number(row.accepted_changes) }
}

/**
 * Makes the facility's writes run one at a time, until the caller's transaction ends.
 *
 * Taken BEFORE any record is read, for two reasons. A push reads a record, merges it, then writes
 * it whole: two pushes that both read it first would lose the edit of the one that writes first.
 * And the number of each change (`change_seq`, migration 010) must follow the order of the commits,
 * or a workstation could move its cursor past a change that has not been committed yet.
 */
export async function lockFacilityWrites(client: pg.PoolClient, siteId: string): Promise<void> {
  await client.query(
    'INSERT INTO site_sync_state (site_id) VALUES ($1) ON CONFLICT (site_id) DO NOTHING',
    [siteId],
  )
  await client.query('SELECT 1 FROM site_sync_state WHERE site_id = $1 FOR UPDATE', [siteId])
}

/**
 * Add `delta` accepted changes, IN THE CALLER'S TRANSACTION.
 *
 * Atomicity with `recordReceived` is the whole point: a counter that could rise without the changes
 * landing, or vice versa, would produce phantom rollbacks and — worse — miss real ones. Callers must
 * therefore pass the transaction client from `withTenant`, never the pool.
 *
 * `bigint` comes back from pg as a string; the caller converts. At one increment per push batch this
 * cannot approach `Number.MAX_SAFE_INTEGER` in any realistic lifetime of an establishment.
 */
export async function bumpAcceptedChanges(
  client: pg.PoolClient,
  siteId: string,
  delta: number,
): Promise<void> {
  if (delta <= 0) return
  await client.query(
    `INSERT INTO site_sync_state (site_id, accepted_changes) VALUES ($1, $2)
     ON CONFLICT (site_id) DO UPDATE SET
       accepted_changes = site_sync_state.accepted_changes + EXCLUDED.accepted_changes,
       updated_at = now()`,
    [siteId, delta],
  )
}
