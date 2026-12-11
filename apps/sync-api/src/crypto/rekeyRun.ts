/**
 * Orchestration for the payload rekey CLI, split out of `rekey.ts` so it carries a test oracle: the
 * CLI module runs `main()` at import time (and calls `process.exit`), so the site-walk aggregation
 * and the exit-code contract could not otherwise be exercised. This module has no side effects on
 * import. See `rekey.ts` for the operator-facing contract and docs/runbooks/key-rotation.md.
 */
import type pg from 'pg'
import { withTenant } from '../db/db.js'
import type { PayloadKeyring } from './payloadCrypto.js'
import { rekeyAccountPlane, rekeySite, rekeySiteIdentity, type RekeyReport } from './payloadRekey.js'
import { log } from '../runtime/observability.js'

/** Totals aggregated across every site walked in one rekey run. */
export interface RekeyTotals {
  converted: number
  unreadable: number
}

/**
 * Walk every site under its own tenant transaction and rekey it, aggregating the totals.
 *
 * Sites are listed OUTSIDE `withTenant`: row-level security scopes every statement to
 * `app.current_site`, so a tenant-scoped connection can only ever see its own site and the walk
 * would silently cover exactly one facility.
 *
 * One transaction per site rather than one for the whole run: a walk that held a single transaction
 * across every facility would pin the xmin horizon for its entire duration, which is exactly what
 * `idle_in_transaction_session_timeout` exists to prevent.
 *
 * `rekeyOne` is injectable so the orchestration — the site listing, the per-site aggregation — is
 * testable without a live database or a real keyring; production passes the real {@link rekeySite}.
 */
export async function rekeyAllSites(
  pool: pg.Pool,
  keyring: PayloadKeyring,
  rekeyOne: (
    client: pg.PoolClient,
    keyring: PayloadKeyring,
    siteId: string,
  ) => Promise<RekeyReport> = rekeySite,
): Promise<RekeyTotals> {
  const { rows: sites } = await pool.query<{ id: string }>('SELECT id FROM sites ORDER BY id')
  log('info', 'payload_rekey_started', {
    sites: sites.length,
    generation: keyring.current.generation,
    readableGenerations: keyring.previous.size + 1,
  })

  let converted = 0
  let unreadable = 0
  for (const site of sites) {
    const report = await withTenant(pool, site.id, (client) => rekeyOne(client, keyring, site.id))
    converted += report.converted
    unreadable += report.unreadable
    log('info', 'payload_rekey_site_done', {
      site: site.id,
      converted: report.converted,
      alreadyCurrent: report.alreadyCurrent,
      unreadable: report.unreadable,
    })
  }
  // The account plane (account-door TOTP secrets) sits outside every facility site —
  // rekeyed once, on the owner pool.
  const accountReport = await rekeyAccountPlane(pool, keyring)
  converted += accountReport.converted
  unreadable += accountReport.unreadable
  log('info', 'payload_rekey_account_plane_done', {
    converted: accountReport.converted,
    alreadyCurrent: accountReport.alreadyCurrent,
    unreadable: accountReport.unreadable,
  })
  return { converted, unreadable }
}

/**
 * Walk every site's identity vault under the IDENTITY keyring (`SYNC_IDENTITY_SECRET`),
 * one tenant transaction per site, exactly as {@link rekeyAllSites} walks the payload columns. The
 * two keyrings rotate independently; on a keyring that did not move every row is already current
 * and nothing is rewritten. `rekeyOne` is injectable for the same reason as there.
 */
export async function rekeyAllSiteIdentities(
  pool: pg.Pool,
  identityKeyring: PayloadKeyring,
  rekeyOne: (
    client: pg.PoolClient,
    keyring: PayloadKeyring,
    siteId: string,
  ) => Promise<RekeyReport> = rekeySiteIdentity,
): Promise<RekeyTotals> {
  const { rows: sites } = await pool.query<{ id: string }>('SELECT id FROM sites ORDER BY id')
  log('info', 'identity_rekey_started', {
    sites: sites.length,
    generation: identityKeyring.current.generation,
    readableGenerations: identityKeyring.previous.size + 1,
  })
  let converted = 0
  let unreadable = 0
  for (const site of sites) {
    const report = await withTenant(pool, site.id, (client) =>
      rekeyOne(client, identityKeyring, site.id),
    )
    converted += report.converted
    unreadable += report.unreadable
    log('info', 'identity_rekey_site_done', {
      site: site.id,
      converted: report.converted,
      alreadyCurrent: report.alreadyCurrent,
      unreadable: report.unreadable,
    })
  }
  return { converted, unreadable }
}

/**
 * The exit-code contract, in one place so a test can pin it: 0 only when every row is on the current
 * generation; a single unreadable row exits 1, because the rotation is NOT finished and the previous
 * secret must stay in the keyring.
 */
export function rekeyExitCode(totals: RekeyTotals): 0 | 1 {
  return totals.unreadable > 0 ? 1 : 0
}
