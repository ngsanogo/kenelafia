import type pg from 'pg'
import type { WireChange } from '@kenelafia/api-contract'
import { requirePayloadKeyring, requirePayloadSecret } from '../config.js'
import { withTenant } from '../db/db.js'
import { createSyncLedgerBuffer } from '../sync/apply/ledger.js'

/**
 * Parks an edit of a record the server did not hold, as a server did before ADR 0020: in the review
 * queue as `update_without_base`, through the ledger a push writes. A push now answers `deferred` and
 * records nothing, but such rows may still wait in a facility's queue, and a requeue replays them.
 */
export async function parkedBeforeDeferral(
  pool: pg.Pool,
  siteId: string,
  deviceId: string,
  change: WireChange,
): Promise<void> {
  await withTenant(pool, siteId, async (client) => {
    const ledger = createSyncLedgerBuffer(
      client,
      siteId,
      deviceId,
      requirePayloadKeyring(),
      requirePayloadSecret(),
    )
    ledger.review(change, 'update_without_base')
    ledger.received(change, 'review')
    await ledger.flush()
  })
}
