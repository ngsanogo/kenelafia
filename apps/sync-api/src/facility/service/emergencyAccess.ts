/**
 * The review of emergency accesses (ADR 0009): the emergency rows of the central journal, their
 * reason for the reviewer, and one decision per row by someone other than its author.
 *
 * Every read and every decision writes its own journal row in the same transaction: the review is
 * itself reconstructible, and a read whose trace fails does not return.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  EMERGENCY_ACCESS_LIST_MAX,
  type EmergencyAccessEntry,
  type EmergencyAccessResponse,
  type EmergencyAccessReview,
  type EmergencyAccessStatus,
  type EmergencyReviewDecision,
  type ProblemCode,
} from '@kenelafia/api-contract'
import { withTenant } from '../../db/db.js'
import { insertAccessAuditRow } from '../../audit/accessAuditDigest.js'
import { decryptField } from '../../crypto/payloadCrypto.js'
import { requirePayloadKeyring } from '../../config.js'
import { mapAccessAuditEntry, type AccessAuditListRow } from './accessAudit.js'
import type { FacilityAccessAuditReader } from './accessAudit.js'

type EmergencyRow = AccessAuditListRow & {
  decision: EmergencyReviewDecision | null
  reviewed_by: string | null
  reviewed_at: Date | null
}

const ENTRY_COLUMNS = `a.id, a.user_id, a.user_id_attested, a.action, a.target_type, a.target_id,
  a.emergency, a.at, a.actor_kind, a.session_id, a.request_id, a.changed_fields,
  a.authoritative_user_id, r.decision, r.reviewed_by, r.reviewed_at`

function entry(row: EmergencyRow): EmergencyAccessEntry {
  const review: EmergencyAccessReview | null =
    row.decision && row.reviewed_by && row.reviewed_at
      ? {
          decision: row.decision,
          reviewedBy: row.reviewed_by,
          reviewedAt: row.reviewed_at.toISOString(),
        }
      : null
  return { ...mapAccessAuditEntry(row), review }
}

async function journal(
  client: pg.PoolClient,
  reader: FacilityAccessAuditReader,
  action: string,
  targetId: string | null,
  changedFields: string[] | null = null,
): Promise<void> {
  await insertAccessAuditRow(client, {
    id: randomUUID(),
    siteId: reader.siteId,
    deviceId: reader.deviceId,
    userId: reader.userId,
    userIdAttested: 'attested',
    authoritativeUserId: reader.userId,
    action,
    targetType: 'access_audit',
    targetId,
    emergency: false,
    reason: null,
    at: new Date().toISOString(),
    actorKind: 'user',
    sessionId: reader.sessionId,
    requestId: randomUUID(),
    changedFields,
  })
}

/**
 * Pending rows, the one waiting longest first, or the last decided first. Ids and labels only,
 * never the reason. Journalled as `journal.view`, like a read of the journal.
 */
export async function listEmergencyAccess(
  pool: pg.Pool,
  reader: FacilityAccessAuditReader,
  status: EmergencyAccessStatus,
): Promise<EmergencyAccessResponse> {
  return withTenant(pool, reader.siteId, async (client) => {
    const pending = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM access_audit a
        WHERE a.site_id = $1 AND a.emergency
          AND NOT EXISTS (SELECT 1 FROM emergency_access_reviews r
                           WHERE r.site_id = a.site_id AND r.audit_id = a.id)`,
      [reader.siteId],
    )
    const rows = await client.query<EmergencyRow>(
      status === 'pending'
        ? `SELECT ${ENTRY_COLUMNS} FROM access_audit a
             LEFT JOIN emergency_access_reviews r ON r.site_id = a.site_id AND r.audit_id = a.id
            WHERE a.site_id = $1 AND a.emergency AND r.audit_id IS NULL
            ORDER BY a.at ASC, a.id LIMIT $2`
        : `SELECT ${ENTRY_COLUMNS} FROM access_audit a
             JOIN emergency_access_reviews r ON r.site_id = a.site_id AND r.audit_id = a.id
            WHERE a.site_id = $1 AND a.emergency
            ORDER BY r.reviewed_at DESC, a.id LIMIT $2`,
      [reader.siteId, EMERGENCY_ACCESS_LIST_MAX],
    )
    await journal(client, reader, 'journal.view', null)
    return {
      pendingCount: Number(pending.rows[0]?.n ?? 0),
      entries: rows.rows.map(entry),
      serverTime: new Date().toISOString(),
    }
  })
}

/**
 * The justification of one emergency row, decrypted for the person who reviews it, and journalled
 * as `emergency-access.reason.read` against that row.
 */
export async function readEmergencyAccessReason(
  pool: pg.Pool,
  reader: FacilityAccessAuditReader,
  auditId: string,
): Promise<{ ok: true; reason: string | null } | { ok: false; code: ProblemCode }> {
  return withTenant(pool, reader.siteId, async (client) => {
    const { rows } = await client.query<{ reason: string | null }>(
      'SELECT reason FROM access_audit WHERE site_id = $1 AND id = $2 AND emergency',
      [reader.siteId, auditId],
    )
    if (rows.length === 0) return { ok: false, code: 'emergency.not_found' }
    const reason = decryptField(requirePayloadKeyring(), reader.siteId, rows[0].reason)
    await journal(client, reader, 'emergency-access.reason.read', auditId)
    return { ok: true, reason }
  })
}

/**
 * Record the decision on one emergency row. Refused when the row is not an emergency of this
 * facility, when the reviewer is its author (declared or proven), and when it already has one.
 */
export async function recordEmergencyAccessReview(
  pool: pg.Pool,
  reader: FacilityAccessAuditReader,
  auditId: string,
  decision: EmergencyReviewDecision,
): Promise<{ ok: true; review: EmergencyAccessReview } | { ok: false; code: ProblemCode }> {
  return withTenant(pool, reader.siteId, async (client) => {
    const { rows } = await client.query<{
      user_id: string
      authoritative_user_id: string | null
    }>(
      `SELECT user_id, authoritative_user_id FROM access_audit
        WHERE site_id = $1 AND id = $2 AND emergency`,
      [reader.siteId, auditId],
    )
    const row = rows[0]
    if (!row) return { ok: false, code: 'emergency.not_found' }
    if (row.user_id === reader.userId || row.authoritative_user_id === reader.userId) {
      return { ok: false, code: 'emergency.self_review' }
    }
    const inserted = await client.query<{ reviewed_at: Date }>(
      `INSERT INTO emergency_access_reviews (site_id, audit_id, decision, reviewed_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (site_id, audit_id) DO NOTHING
       RETURNING reviewed_at`,
      [reader.siteId, auditId, decision, reader.userId],
    )
    if (inserted.rows.length === 0) return { ok: false, code: 'emergency.already_reviewed' }
    await journal(client, reader, 'emergency-access.review', auditId, ['decision'])
    return {
      ok: true,
      review: {
        decision,
        reviewedBy: reader.userId,
        reviewedAt: inserted.rows[0].reviewed_at.toISOString(),
      },
    }
  })
}
