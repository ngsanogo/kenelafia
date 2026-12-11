/**
 * Tamper-evidence verifier for the central access journal.
 *
 * Recomputes each `access_audit_digest` and confronts it with the row it proves. A row and its
 * digest can disagree in three ways, and each says something different to whoever investigates:
 *   - digest present, row present, digests DIVERGE       → `tampered` (the row was rewritten);
 *   - digest present, row ABSENT (orphan)                → `deleted` if the row was too young to have
 *                                                          been legitimately reaped, else `reaped`;
 *   - `access_audit` row present, NO digest              → `undigested` (a row written before this
 *                                                          feature, or — if recent — a bug).
 *
 * WHY the age split on orphans. Retention (`accessAuditPurge.ts`) may DELETE the old
 * end of `access_audit` through the application role, but only rows past the retention window; the
 * digest table has no DELETE grant, so a reaped row leaves an orphan digest BY DESIGN. Flagging every
 * orphan as tampering would cry wolf on routine retention — the "fail-closed does not mean healthy"
 * trap. So an orphan whose audit time is older than the window is `reaped` (authorized); only a
 * younger orphan, which the application role could not have deleted, is `deleted` (a superuser or an
 * out-of-band write — exactly what this verifier exists to surface).
 *
 * The walk is a keyset cursor to EXHAUSTION, never a bare `LIMIT` (a page cut short silently stops
 * verifying the rest). Memory is bounded by the number of ANOMALIES, not the number of
 * rows: counts are exact and only tampered/deleted findings (near-zero in a healthy site) are
 * collected. Runs UNDER the tenant, so RLS scopes both tables to the current site.
 */
import type { PoolClient, QueryResult } from 'pg'
import {
  ACCESS_AUDIT_DIGEST_COLUMNS,
  computeAccessAuditDigest,
  type AccessAuditDigestRow,
} from './accessAuditDigest.js'
import { accessAuditRetentionDays } from './accessAuditPurge.js'

/** A flagged row — id and event time only, never PHI (`reason` is not read here). */
interface AccessAuditIntegrityFinding {
  id: string
  at: string
}

export interface AccessAuditIntegrityReport {
  /** Digest rows examined. */
  digestsChecked: number
  /** Digest present, row present, digests match. */
  verified: number
  /** Digest present, row present, digests DIVERGE — the row was altered. */
  tampered: AccessAuditIntegrityFinding[]
  /** Orphan digest younger than the retention window — the row was deleted out of band. */
  deleted: AccessAuditIntegrityFinding[]
  /** Orphan digest older than the retention window — a legitimate retention reap, not tampering. */
  reaped: number
  /** `access_audit` rows with no digest (pre-feature history, or — if recent — a bug). */
  undigested: number
  /**
   * Newest `access_audit.at` among the undigested rows, ISO, or null when there are none. A value
   * AFTER this feature's deployment means an insert path failed to write a digest — a code bug — as
   * opposed to the expected pre-deployment backlog.
   */
  undigestedNewestAt: string | null
}

/** Rows per keyset batch. Small enough not to pin a long scan, large enough to amortise round trips. */
const VERIFY_BATCH = 1000

interface DigestJoinRow {
  digest_id: string
  digest_at: Date
  digest: Buffer
  a_id: string | null
  a_site_id: string | null
  a_device_id: string | null
  a_user_id: string | null
  a_user_id_attested: string | null
  a_authoritative_user_id: string | null
  a_action: string | null
  a_target_type: string | null
  a_target_id: string | null
  a_emergency: boolean | null
  a_at: Date | null
}

/** The `access_audit` half of the join, mapped to the shape the digest is computed over. */
function joinRowToAuditRow(row: DigestJoinRow): AccessAuditDigestRow {
  return {
    id: row.a_id!,
    site_id: row.a_site_id!,
    device_id: row.a_device_id!,
    user_id: row.a_user_id!,
    user_id_attested: row.a_user_id_attested!,
    authoritative_user_id: row.a_authoritative_user_id,
    action: row.a_action!,
    target_type: row.a_target_type,
    target_id: row.a_target_id,
    emergency: row.a_emergency === true,
    at: row.a_at!,
  }
}

/**
 * Verify one site's access journal against its digests. `now` and `retentionDays` are injectable so a
 * test can place an orphan on either side of the window boundary; both default to production values.
 */
export async function verifyAccessAuditIntegrity(
  client: PoolClient,
  siteId: string,
  opts: { now?: Date; retentionDays?: number } = {},
): Promise<AccessAuditIntegrityReport> {
  const now = opts.now ?? new Date()
  const retentionDays = opts.retentionDays ?? accessAuditRetentionDays()
  const reapCutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000)

  const report: AccessAuditIntegrityReport = {
    digestsChecked: 0,
    verified: 0,
    tampered: [],
    deleted: [],
    reaped: 0,
    undigested: 0,
    undigestedNewestAt: null,
  }

  // Prefix each digest column with `a.` and alias it, so the audit half never collides with the
  // digest half of the join and the mapper reads one fixed set of names.
  const auditSelect = ACCESS_AUDIT_DIGEST_COLUMNS.split(', ')
    .map((col) => `a.${col} AS a_${col}`)
    .join(', ')

  let cursor: string | null = null
  for (;;) {
    const batch: QueryResult<DigestJoinRow> = await client.query(
      `SELECT d.id AS digest_id, d.at AS digest_at, d.digest AS digest, ${auditSelect}
       FROM access_audit_digest d
       LEFT JOIN access_audit a ON a.id = d.id
       WHERE d.site_id = $1 AND ($2::uuid IS NULL OR d.id > $2::uuid)
       ORDER BY d.id
       LIMIT $3`,
      [siteId, cursor, VERIFY_BATCH],
    )
    if (batch.rows.length === 0) break

    for (const row of batch.rows) {
      report.digestsChecked++
      if (row.a_id === null) {
        // Orphan: the audit row is gone. Old enough to have been legitimately reaped, or deleted?
        if (row.digest_at < reapCutoff) {
          report.reaped++
        } else {
          report.deleted.push({ id: row.digest_id, at: row.digest_at.toISOString() })
        }
        continue
      }
      const recomputed = computeAccessAuditDigest(joinRowToAuditRow(row))
      if (recomputed.equals(row.digest)) {
        report.verified++
      } else {
        report.tampered.push({ id: row.digest_id, at: row.digest_at.toISOString() })
      }
    }
    cursor = batch.rows[batch.rows.length - 1].digest_id
  }

  // The reverse orphan: an audit row that carries no digest. An aggregate, so no rows are
  // materialised — the newest `at` tells apart pre-feature history from a recent insert that skipped
  // its digest (a bug).
  const undigested = await client.query<{ n: number; newest: Date | null }>(
    `SELECT count(*)::int AS n, max(a.at) AS newest
     FROM access_audit a
     LEFT JOIN access_audit_digest d ON d.id = a.id
     WHERE a.site_id = $1 AND d.id IS NULL`,
    [siteId],
  )
  report.undigested = undigested.rows[0]?.n ?? 0
  const newest = undigested.rows[0]?.newest ?? null
  report.undigestedNewestAt = newest ? newest.toISOString() : null

  return report
}
