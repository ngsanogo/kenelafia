/**
 * Security / personal-data incident register. Tenant RLS confines each facility; every state change
 * is journaled in the same transaction as the write.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type {
  IncidentStatus,
  OpenSecurityIncidentRequest,
  SecurityIncident,
  UpdateSecurityIncidentRequest,
} from '@kenelafia/api-contract'
import { insertAccessAuditRow } from './accessAuditDigest.js'
import { withTenant } from '../db/db.js'

export interface IncidentActor {
  siteId: string
  deviceId: string
  userId: string
  sessionId: string | null
}

interface IncidentRow {
  incident_id: string
  opened_at: Date
  opened_by: string | null
  closed_at: Date | null
  severity: SecurityIncident['severity']
  category: SecurityIncident['category']
  summary: string
  status: IncidentStatus
}

const COLUMNS = 'incident_id, opened_at, opened_by, closed_at, severity, category, summary, status'

function toIncident(row: IncidentRow): SecurityIncident {
  return {
    incidentId: row.incident_id,
    openedAt: row.opened_at.toISOString(),
    openedBy: row.opened_by,
    closedAt: row.closed_at ? row.closed_at.toISOString() : null,
    severity: row.severity,
    category: row.category,
    summary: row.summary,
    status: row.status,
  }
}

async function journal(
  client: pg.PoolClient,
  actor: IncidentActor,
  action: string,
  incidentId: string | null,
  changedFields: string[] | null,
): Promise<void> {
  await insertAccessAuditRow(client, {
    id: randomUUID(),
    siteId: actor.siteId,
    deviceId: actor.deviceId,
    userId: actor.userId,
    userIdAttested: 'attested',
    authoritativeUserId: actor.userId,
    action,
    targetType: 'security_incident',
    targetId: incidentId,
    emergency: false,
    reason: null,
    at: new Date().toISOString(),
    actorKind: 'user',
    sessionId: actor.sessionId,
    requestId: randomUUID(),
    changedFields,
  })
}

export async function listSecurityIncidents(pool: pg.Pool, siteId: string): Promise<SecurityIncident[]> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<IncidentRow>(
      `SELECT ${COLUMNS} FROM security_incidents WHERE site_id = $1 ORDER BY opened_at DESC, incident_id`,
      [siteId],
    ),
  )
  return rows.map(toIncident)
}

export async function openSecurityIncident(
  pool: pg.Pool,
  actor: IncidentActor,
  input: OpenSecurityIncidentRequest,
): Promise<SecurityIncident> {
  const incidentId = randomUUID()
  return withTenant(pool, actor.siteId, async (client) => {
    const { rows } = await client.query<IncidentRow>(
      `INSERT INTO security_incidents (site_id, incident_id, opened_by, severity, category, summary, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'open') RETURNING ${COLUMNS}`,
      [actor.siteId, incidentId, actor.userId, input.severity, input.category, input.summary],
    )
    await journal(client, actor, 'security-incident.open', incidentId, null)
    return toIncident(rows[0])
  })
}

const ORDER: Record<IncidentStatus, number> = { open: 0, contained: 1, closed: 2 }

export type UpdateIncidentOutcome =
  | { ok: true; incident: SecurityIncident }
  | { ok: false; code: 'incident.not_found' | 'incident.closed' | 'incident.invalid_transition' }

/**
 * Move forward or amend severity / summary. Closed is final; status never goes backwards.
 * `FOR UPDATE` so two responders cannot both pass the transition check on the same state.
 */
export async function updateSecurityIncident(
  pool: pg.Pool,
  actor: IncidentActor,
  incidentId: string,
  patch: UpdateSecurityIncidentRequest,
): Promise<UpdateIncidentOutcome> {
  return withTenant(pool, actor.siteId, async (client) => {
    const found = await client.query<IncidentRow>(
      `SELECT ${COLUMNS} FROM security_incidents WHERE site_id = $1 AND incident_id = $2 FOR UPDATE`,
      [actor.siteId, incidentId],
    )
    const current = found.rows[0]
    if (!current) return { ok: false, code: 'incident.not_found' } as const
    if (current.status === 'closed') return { ok: false, code: 'incident.closed' } as const
    if (patch.status !== undefined && ORDER[patch.status] < ORDER[current.status]) {
      return { ok: false, code: 'incident.invalid_transition' } as const
    }
    const status = patch.status ?? current.status
    const { rows } = await client.query<IncidentRow>(
      `UPDATE security_incidents
          SET severity = $3, summary = $4, status = $5,
              closed_at = CASE WHEN $5 = 'closed' THEN now() ELSE closed_at END
        WHERE site_id = $1 AND incident_id = $2
        RETURNING ${COLUMNS}`,
      [
        actor.siteId,
        incidentId,
        patch.severity ?? current.severity,
        patch.summary ?? current.summary,
        status,
      ],
    )
    await journal(
      client,
      actor,
      status === 'closed' ? 'security-incident.close' : 'security-incident.update',
      incidentId,
      Object.keys(patch),
    )
    return { ok: true, incident: toIncident(rows[0]) } as const
  })
}
