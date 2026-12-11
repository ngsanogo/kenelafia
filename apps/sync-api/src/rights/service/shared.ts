import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type {
  PersonSubjectRequest,
  ProblemCode,
  SubjectRequest,
  SubjectRequestFiler,
  SubjectRequestKind,
  SubjectRequestStatus,
} from '@kenelafia/api-contract'
import { insertAccessAuditRow } from '../../audit/accessAuditDigest.js'
import { withTenant } from '../../db/db.js'
import { requirePayloadKeyring } from '../../config.js'
import { decryptPayload } from '../../crypto/payloadCrypto.js'

/** A signed-in staff member at this establishment, on this workstation. */
export interface StaffActor {
  userId: string
  deviceId: string
}

export type Fail = { ok: false; code: ProblemCode }

export interface RequestRow {
  request_id: string
  kind: SubjectRequestKind
  status: SubjectRequestStatus
  patient_id: string | null
  ecosystem_account_id: string | null
  requested_by: SubjectRequestFiler
  actor_user_id: string | null
  created_at: Date
  closed_at: Date | null
  closed_by: string | null
  last_attempt_at: Date | null
  last_attempt_complete: boolean | null
  requested_by_name?: string | null
  closed_by_name?: string | null
}

export const REQUEST_COLUMNS = `r.request_id, r.kind, r.status, r.patient_id, r.ecosystem_account_id,
  r.requested_by, r.actor_user_id, r.created_at, r.closed_at, r.closed_by, r.last_attempt_at,
  r.last_attempt_complete`

/** Audit in the caller's transaction; a failed insert aborts the act (same contract as erasure). */
export async function auditOrAbort(
  client: pg.PoolClient,
  input: {
    siteId: string
    userId: string
    deviceId: string
    action: string
    targetType: string
    targetId: string
  },
): Promise<void> {
  const stored = await insertAccessAuditRow(client, {
    id: randomUUID(),
    siteId: input.siteId,
    deviceId: input.deviceId,
    userId: input.userId,
    userIdAttested: 'attested',
    authoritativeUserId: input.userId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    emergency: false,
    reason: null,
    at: new Date(),
  })
  if (!stored) throw new Error(`${input.action} audit row was not written`)
}

/** Decrypted `readableId` for staff lists; missing or unreadable rows show as unknown, not invented. */
async function recordNumbers(
  client: pg.PoolClient,
  siteId: string,
  patientIds: string[],
): Promise<Map<string, string>> {
  const numbers = new Map<string, string>()
  if (patientIds.length === 0) return numbers
  const keyring = requirePayloadKeyring()
  const { rows } = await client.query<{ id: string; payload: Record<string, unknown> }>(
    `SELECT id, payload FROM entities
      WHERE site_id = $1 AND entity_type = 'Patient' AND id = ANY($2::uuid[]) AND purged_at IS NULL`,
    [siteId, patientIds],
  )
  for (const row of rows) {
    try {
      const readable = decryptPayload(keyring, siteId, row.payload).readableId
      if (typeof readable === 'string' && readable.length > 0) numbers.set(row.id, readable)
    } catch {
      // Unreadable id: show unknown in the list; request handling continues.
    }
  }
  return numbers
}

function toRequest(siteId: string, row: RequestRow, numbers: Map<string, string>): SubjectRequest {
  return {
    requestId: row.request_id,
    siteId,
    kind: row.kind,
    status: row.status,
    patientId: row.patient_id,
    recordNumber: row.patient_id ? (numbers.get(row.patient_id) ?? null) : null,
    requestedBy: row.requested_by,
    requestedByName: row.requested_by === 'staff' ? (row.requested_by_name ?? null) : null,
    createdAt: row.created_at.toISOString(),
    closedAt: row.closed_at?.toISOString() ?? null,
    closedByName: row.closed_by_name ?? null,
    lastAttemptAt: row.last_attempt_at?.toISOString() ?? null,
    lastAttemptComplete: row.last_attempt_complete,
  }
}

export async function selectRequests(
  client: pg.PoolClient,
  siteId: string,
  requestId: string | null,
): Promise<SubjectRequest[]> {
  const { rows } = await client.query<RequestRow>(
    `SELECT ${REQUEST_COLUMNS}, ru.name AS requested_by_name, cu.name AS closed_by_name
       FROM subject_requests r
       LEFT JOIN facility_users ru ON ru.site_id = r.site_id AND ru.user_id = r.actor_user_id
       LEFT JOIN facility_users cu ON cu.site_id = r.site_id AND cu.user_id = r.closed_by
      WHERE r.site_id = $1 AND ($2::uuid IS NULL OR r.request_id = $2::uuid)
      -- Open requests first, whatever their age: the bound below may hide old closed ones,
      -- never one that still waits for an answer.
      ORDER BY (r.status = 'received') DESC, r.created_at DESC
      LIMIT 200`,
    [siteId, requestId],
  )
  const numbers = await recordNumbers(client, siteId, [
    ...new Set(rows.map((row) => row.patient_id).filter((id): id is string => id !== null)),
  ])
  return rows.map((row) => toRequest(siteId, row, numbers))
}

export async function readRequest(
  pool: pg.Pool,
  siteId: string,
  requestId: string,
): Promise<SubjectRequest> {
  const [request] = await withTenant(pool, siteId, (client) => selectRequests(client, siteId, requestId))
  if (!request) throw new Error('subject request vanished after it was written')
  return request
}

/** Insert or return the open twin; retry once if it closed between conflict and lookup. */
export async function insertOrFindOpen(
  client: pg.PoolClient,
  input: {
    siteId: string
    kind: SubjectRequestKind
    patientId: string | null
    ecosystemAccountId: string | null
    requestedBy: SubjectRequestFiler
    actorUserId: string | null
  },
): Promise<{ requestId: string; created: boolean }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const requestId = randomUUID()
    const inserted = await client.query(
      `INSERT INTO subject_requests
         (site_id, request_id, kind, status, patient_id, ecosystem_account_id, requested_by, actor_user_id)
       VALUES ($1, $2, $3, 'received', $4, $5, $6, $7)
       ON CONFLICT DO NOTHING`,
      [
        input.siteId,
        requestId,
        input.kind,
        input.patientId,
        input.ecosystemAccountId,
        input.requestedBy,
        input.actorUserId,
      ],
    )
    if (inserted.rowCount === 1) return { requestId, created: true }
    const { rows } = await client.query<{ request_id: string }>(
      input.patientId
        ? `SELECT request_id FROM subject_requests
            WHERE site_id = $1 AND kind = $2 AND status = 'received' AND patient_id = $3::uuid`
        : `SELECT request_id FROM subject_requests
            WHERE site_id = $1 AND kind = $2 AND status = 'received' AND patient_id IS NULL
              AND ecosystem_account_id = $3::uuid`,
      [input.siteId, input.kind, input.patientId ?? input.ecosystemAccountId],
    )
    const existing = rows[0]?.request_id
    if (existing) {
      // Link the account on an existing staff-opened request so it appears on `/pro/compte`.
      if (input.ecosystemAccountId && input.patientId) {
        await client.query(
          `UPDATE subject_requests SET ecosystem_account_id = $3
            WHERE site_id = $1 AND request_id = $2 AND ecosystem_account_id IS NULL`,
          [input.siteId, existing, input.ecosystemAccountId],
        )
      }
      return { requestId: existing, created: false }
    }
  }
  throw new Error('subject request could neither be inserted nor found open')
}

export function toPersonRequest(row: {
  request_id: string
  site_id: string
  name: string
  kind: SubjectRequestKind
  status: SubjectRequestStatus
  created_at: Date
  closed_at: Date | null
}): PersonSubjectRequest {
  return {
    requestId: row.request_id,
    siteId: row.site_id,
    siteName: row.name,
    kind: row.kind,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    closedAt: row.closed_at?.toISOString() ?? null,
  }
}

export async function requestState(
  client: pg.PoolClient,
  siteId: string,
  requestId: string,
): Promise<SubjectRequestStatus | null> {
  const { rows } = await client.query<{ status: SubjectRequestStatus }>(
    `SELECT status FROM subject_requests WHERE site_id = $1 AND request_id = $2`,
    [siteId, requestId],
  )
  return rows[0]?.status ?? null
}
