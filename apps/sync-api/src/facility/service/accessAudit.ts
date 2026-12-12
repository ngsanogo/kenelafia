import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type {
  AccessAttestation,
  AccessAuditEntry,
  FacilityAccessAuditResponse,
} from '@kenelafia/api-contract'
import { ACCESS_AUDIT_QUERY_LIMITS } from '@kenelafia/api-contract'
import { csvField } from '@kenelafia/core/csv'
import { withTenant } from '../../db/db.js'
import { insertAccessAuditRow } from '../../audit/accessAuditDigest.js'

/** Filters accepted by {@link listFacilityAccessAudit} / {@link exportFacilityAccessAuditCsv}. */
export interface FacilityAccessAuditFilters {
  from?: string
  to?: string
  userId?: string
  action?: string
  targetId?: string
  limit: number
  before?: string
  beforeId?: string
}

/** Who is reading the journal — used to write the `journal.view` / `journal.export` row. */
export interface FacilityAccessAuditReader {
  siteId: string
  deviceId: string
  userId: string
  sessionId: string | null
}

export type AccessAuditListRow = {
  id: string
  user_id: string
  user_id_attested: AccessAttestation
  authoritative_user_id: string | null
  action: string
  target_type: string | null
  target_id: string | null
  emergency: boolean
  at: Date
  actor_kind: 'user' | 'system'
  session_id: string | null
  request_id: string | null
  changed_fields: string[] | null
}

export function mapAccessAuditEntry(row: AccessAuditListRow): AccessAuditEntry {
  return {
    id: row.id,
    userId: row.user_id,
    authoritativeUserId: row.authoritative_user_id ?? null,
    attested: row.user_id_attested,
    action: row.action,
    targetType: row.target_type ?? null,
    targetId: row.target_id ?? null,
    emergency: row.emergency === true,
    at: row.at instanceof Date ? row.at.toISOString() : String(row.at),
    actorKind: row.actor_kind === 'system' ? 'system' : 'user',
    sessionId: row.session_id ?? null,
    requestId: row.request_id ?? null,
    changedFields: row.changed_fields ?? null,
  }
}

/**
 * Build the WHERE clause + params for a filtered journal read. `site_id` is always bound as $1;
 * further filters append. A page is cut at a row, named by its id: one push writes many rows at the
 * same instant, and `at < before` alone leaves out those the cut falls among.
 */
function accessAuditFilterSql(
  siteId: string,
  filters: FacilityAccessAuditFilters,
): { where: string; params: unknown[] } {
  const params: unknown[] = [siteId]
  const parts = ['site_id = $1']
  if (filters.from) {
    params.push(filters.from)
    parts.push(`at >= $${params.length}::timestamptz`)
  }
  if (filters.to) {
    params.push(filters.to)
    parts.push(`at <= $${params.length}::timestamptz`)
  }
  if (filters.userId) {
    params.push(filters.userId)
    parts.push(`user_id = $${params.length}::uuid`)
  }
  if (filters.action) {
    params.push(filters.action)
    parts.push(`action = $${params.length}`)
  }
  if (filters.targetId) {
    params.push(filters.targetId)
    parts.push(`target_id = $${params.length}::uuid`)
  }
  if (filters.before) {
    params.push(filters.before)
    parts.push(`at < $${params.length}::timestamptz`)
  }
  if (filters.beforeId) {
    params.push(filters.beforeId)
    parts.push(
      `(at, id) < (SELECT at, id FROM access_audit WHERE site_id = $1 AND id = $${params.length}::uuid)`,
    )
  }
  return { where: parts.join(' AND '), params }
}

/**
 * Central-journal read for an admin. Under the tenant RLS context, returns
 * per-label counts and a filtered page of entries — labels and ids only, never the encrypted reason.
 * Writes a `journal.view` row in the SAME transaction so a consultation of the journal is itself
 * reconstructible (fail-closed: if that insert fails, the read does not return).
 */
export async function listFacilityAccessAudit(
  pool: pg.Pool,
  reader: FacilityAccessAuditReader,
  filters: FacilityAccessAuditFilters,
): Promise<FacilityAccessAuditResponse> {
  return withTenant(pool, reader.siteId, async (client) => {
    const counts = { attested: 0, unbound: 0, mismatch: 0 }
    const c = await client.query<{ user_id_attested: AccessAttestation; n: string }>(
      `SELECT user_id_attested, count(*)::text AS n FROM access_audit WHERE site_id = $1 GROUP BY user_id_attested`,
      [reader.siteId],
    )
    for (const row of c.rows) {
      if (row.user_id_attested in counts) counts[row.user_id_attested] = Number(row.n)
    }

    const { where, params } = accessAuditFilterSql(reader.siteId, filters)
    const limit = Math.min(Math.max(1, filters.limit), ACCESS_AUDIT_QUERY_LIMITS.max)
    params.push(limit + 1)
    const r = await client.query<AccessAuditListRow>(
      `SELECT id, user_id, user_id_attested, action, target_type, target_id, emergency, at,
              actor_kind, session_id, request_id, changed_fields, authoritative_user_id
       FROM access_audit
       WHERE ${where}
       ORDER BY at DESC, id DESC
       LIMIT $${params.length}`,
      params,
    )
    const hasMore = r.rows.length > limit
    const page = hasMore ? r.rows.slice(0, limit) : r.rows
    const recent = page.map(mapAccessAuditEntry)

    const requestId = randomUUID()
    await insertAccessAuditRow(client, {
      id: randomUUID(),
      siteId: reader.siteId,
      deviceId: reader.deviceId,
      userId: reader.userId,
      userIdAttested: 'attested',
      authoritativeUserId: reader.userId,
      action: 'journal.view',
      targetType: 'access_audit',
      targetId: null,
      emergency: false,
      reason: null,
      at: new Date().toISOString(),
      actorKind: 'user',
      sessionId: reader.sessionId,
      requestId,
      changedFields: null,
    })

    return { counts, recent, hasMore, serverTime: new Date().toISOString() }
  })
}

/**
 * CSV export of the filtered central journal (ids and action codes only — never `reason`).
 * Writes `journal.export` in the same transaction as the SELECT.
 */
export async function exportFacilityAccessAuditCsv(
  pool: pg.Pool,
  reader: FacilityAccessAuditReader,
  filters: FacilityAccessAuditFilters,
): Promise<{ csv: string; rowCount: number }> {
  return withTenant(pool, reader.siteId, async (client) => {
    const exportFilters: FacilityAccessAuditFilters = {
      ...filters,
      limit: ACCESS_AUDIT_QUERY_LIMITS.exportMax,
      before: undefined,
      beforeId: undefined,
    }
    const { where, params } = accessAuditFilterSql(reader.siteId, exportFilters)
    params.push(ACCESS_AUDIT_QUERY_LIMITS.exportMax)
    const r = await client.query<AccessAuditListRow>(
      `SELECT id, user_id, user_id_attested, action, target_type, target_id, emergency, at,
              actor_kind, session_id, request_id, changed_fields, authoritative_user_id
       FROM access_audit
       WHERE ${where}
       ORDER BY at DESC
       LIMIT $${params.length}`,
      params,
    )

    const requestId = randomUUID()
    await insertAccessAuditRow(client, {
      id: randomUUID(),
      siteId: reader.siteId,
      deviceId: reader.deviceId,
      userId: reader.userId,
      userIdAttested: 'attested',
      authoritativeUserId: reader.userId,
      action: 'journal.export',
      targetType: 'access_audit',
      targetId: null,
      emergency: false,
      reason: null,
      at: new Date().toISOString(),
      actorKind: 'user',
      sessionId: reader.sessionId,
      requestId,
      changedFields: null,
    })

    const header = [
      'id',
      'at',
      'userId',
      'attested',
      'actorKind',
      'action',
      'targetType',
      'targetId',
      'changedFields',
      'emergency',
      'sessionId',
      'requestId',
      'authoritativeUserId',
    ]
    const lines = [header.join(',')]
    for (const row of r.rows) {
      const e = mapAccessAuditEntry(row)
      lines.push(
        [
          e.id,
          e.at,
          e.userId,
          e.attested,
          e.actorKind,
          e.action,
          e.targetType ?? '',
          e.targetId ?? '',
          (e.changedFields ?? []).join('|'),
          e.emergency ? 'true' : 'false',
          e.sessionId ?? '',
          e.requestId ?? '',
          e.authoritativeUserId ?? '',
        ]
          .map((cell) => csvField(cell))
          .join(','),
      )
    }
    return { csv: `${lines.join('\n')}\n`, rowCount: r.rows.length }
  })
}
