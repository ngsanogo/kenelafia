/**
 * Technical retention for `access_audit`.
 *
 * Legal retention is `TODO (legal)` in `docs/compliance/retention-policy.md`. Until counsel sets a
 * jurisdiction-specific floor, enforce a long technical ceiling so the table cannot grow forever.
 *
 * Do not purge `sync_received` here: it is the change-id dedup set; purging would let an ancient
 * change_id re-apply while `accepted_changes` stays monotonic.
 */
import type { PoolClient } from 'pg'
import { readNonNegativeNumberEnv } from '../config.js'

/** Default: 2 years. Override with `ACCESS_AUDIT_RETENTION_DAYS` (non-negative integer). */
export const ACCESS_AUDIT_RETENTION_DAYS_DEFAULT = 730

/**
 * Schema RESTRICTIVE RLS: the application role cannot delete rows younger than this (blast radius
 * of a compromise). Clamp the configured window to this floor so a too-short setting cannot make
 * the sweep report success while deleting nothing.
 */
export const ACCESS_AUDIT_RETENTION_FLOOR_DAYS = 90

export function accessAuditRetentionDays(): number {
  const configured =
    readNonNegativeNumberEnv('ACCESS_AUDIT_RETENTION_DAYS') ?? ACCESS_AUDIT_RETENTION_DAYS_DEFAULT
  return Math.max(configured, ACCESS_AUDIT_RETENTION_FLOOR_DAYS)
}

/**
 * Delete access_audit rows older than the retention window for the current tenant.
 * Bounded DELETE (LIMIT via CTE) so a first sweep after years of backlog cannot lock the table.
 */
export async function purgeOldAccessAudit(
  client: PoolClient,
  now: Date,
  retentionDays: number = accessAuditRetentionDays(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000)
  const res = await client.query(
    `WITH doomed AS (
       SELECT id FROM access_audit
       WHERE at < $1
       ORDER BY at ASC
       LIMIT 2000
     )
     DELETE FROM access_audit WHERE id IN (SELECT id FROM doomed)`,
    [cutoff],
  )
  return res.rowCount ?? 0
}
