/**
 * `pnpm --filter @kenelafia/sync-api audit:verify` — confront the central access journal with its
 * tamper-evidence digests.
 *
 * Exit code is the contract, because an auditor or an incident responder reads that, not the log:
 *   0 — no `access_audit` row was altered or deleted out of band (a legitimate retention reap and
 *       pre-feature `undigested` rows are reported, but do NOT fail the run);
 *   1 — at least one row DIVERGES from its digest, or an orphan digest names a row too young to have
 *       been legitimately reaped. Either is a second, competent write over the journal — exactly the
 *       act the digest exists to make visible. The flagged ids are logged (no PHI) so the exact rows
 *       can be investigated.
 *
 * Unkeyed digests in the same database prove CORRUPTION, not non-repudiation: whoever can write
 * `access_audit` can recompute a digest.
 */
import '@kenelafia/config/env/load'
import { createPool, withTenant } from '../db/db.js'
import { verifyAccessAuditIntegrity } from './accessAuditIntegrity.js'
import { errorCode, errorName, log } from '../runtime/observability.js'

async function main(): Promise<void> {
  const pool = createPool()
  let verified = 0
  let tampered = 0
  let deleted = 0
  let reaped = 0
  let undigested = 0

  try {
    // Sites listed OUTSIDE `withTenant` for the same reason as the rekey walk: RLS scopes every
    // statement to `app.current_site`, so a tenant-scoped connection would only ever see one site.
    const { rows: sites } = await pool.query<{ id: string }>('SELECT id FROM sites ORDER BY id')
    log('info', 'audit_verify_started', { sites: sites.length })

    for (const site of sites) {
      const report = await withTenant(pool, site.id, (client) =>
        verifyAccessAuditIntegrity(client, site.id),
      )
      verified += report.verified
      tampered += report.tampered.length
      deleted += report.deleted.length
      reaped += report.reaped
      undigested += report.undigested
      const anomalies = report.tampered.length + report.deleted.length
      log(anomalies > 0 ? 'error' : 'info', 'audit_verify_site_done', {
        site: site.id,
        digestsChecked: report.digestsChecked,
        verified: report.verified,
        tampered: report.tampered.length,
        deleted: report.deleted.length,
        reaped: report.reaped,
        undigested: report.undigested,
        undigestedNewestAt: report.undigestedNewestAt,
        // Ids only (no PHI): the rows to investigate when the run fails.
        tamperedIds: report.tampered.map((f) => f.id),
        deletedIds: report.deleted.map((f) => f.id),
      })
    }
  } finally {
    await pool.end()
  }

  if (tampered > 0 || deleted > 0) {
    log('error', 'audit_verify_failed', {
      tampered,
      deleted,
      note: 'access_audit rows diverge from their digest or were deleted out of band — investigate the flagged ids before trusting the journal',
    })
    process.exit(1)
  }
  log('info', 'audit_verify_complete', { verified, reaped, undigested })
}

main().catch((err) => {
  // Name only: never quote a row value on the error path.
  log('error', 'audit_verify_crashed', { error: errorName(err), code: errorCode(err) })
  process.exit(1)
})
