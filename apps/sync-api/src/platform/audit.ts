import { randomUUID } from 'node:crypto'
import type pg from 'pg'

/** Pool or in-transaction client — both expose `.query` for the audit insert. */
export type PlatformAuditDb = pg.Pool | pg.PoolClient

export async function writePlatformAudit(
  db: PlatformAuditDb,
  operatorId: string | null,
  action: string,
  siteId: string | null,
  detail: Record<string, unknown> = {},
): Promise<void> {
  await db.query(
    'INSERT INTO platform_audit_log (id, operator_id, action, site_id, detail) VALUES ($1, $2, $3, $4, $5)',
    [randomUUID(), operatorId, action, siteId, JSON.stringify(detail)],
  )
}
