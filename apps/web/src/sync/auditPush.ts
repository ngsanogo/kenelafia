import type { KenelafiaDB } from '@/repo/db/schema'
import type { AccessLogEntry } from '@kenelafia/domain/entities'
import { SINGLETON, type AuditPushSingleton } from '@kenelafia/domain/identity'
import type { KeyProvider } from '@/repo/keyProvider'
import { hydrateAccessLogEntry } from '@/repo/auditSeal'
import { reportEvent } from '@/core/observability'
import { createSyncFetch, SyncHttpError, type SyncClientOptions } from './config'
import { AUDIT_PUSH_BATCH_SIZE } from './constants'

/** Server verdict for an audit batch (see `apps/sync-api/src/app.ts` POST /sync/audit). */
interface AuditPushResponse {
  accepted: number
  /** Permanently malformed events, dropped on purpose. */
  rejected: number
  /** Transient server faults — the client must re-send (idempotent by id). */
  failed: number
  unattested: number
}

interface AccessAuditEventWire {
  id: string
  at: string
  userId: string
  action: string
  targetType?: string
  targetId?: string
  emergency?: boolean
  reason?: string
}

function toWireEvent(row: AccessLogEntry): AccessAuditEventWire {
  return {
    id: row.id,
    at: row.at,
    userId: row.userId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    emergency: row.emergency,
    reason: row.reason,
  }
}

async function readCursor(db: KenelafiaDB): Promise<number> {
  const row = (await db.singletons.get(SINGLETON.auditPush)) as AuditPushSingleton | undefined
  return row?.lastSeq ?? 0
}

async function writeCursor(db: KenelafiaDB, lastSeq: number): Promise<void> {
  await db.singletons.put({ key: SINGLETON.auditPush, lastSeq } satisfies AuditPushSingleton)
}

/**
 * Parse the audit push body fail-closed: missing or non-numeric counters must not become 0, or a
 * malformed 200 would silently advance the cursor past events that never landed.
 */
export function parseAuditPushResponseBody(body: unknown): AuditPushResponse {
  if (!body || typeof body !== 'object') {
    throw new SyncHttpError(200, 'audit_push_malformed')
  }
  const o = body as Record<string, unknown>
  if (
    typeof o.accepted !== 'number' ||
    typeof o.rejected !== 'number' ||
    typeof o.failed !== 'number' ||
    !Number.isFinite(o.accepted) ||
    !Number.isFinite(o.rejected) ||
    !Number.isFinite(o.failed)
  ) {
    throw new SyncHttpError(200, 'audit_push_malformed')
  }
  const unattested = typeof o.unattested === 'number' && Number.isFinite(o.unattested) ? o.unattested : 0
  return {
    accepted: o.accepted,
    rejected: o.rejected,
    failed: o.failed,
    unattested,
  }
}

/** Push local access audit entries to the central server (idempotent by event id). */
export async function pushAccessAudit(
  db: KenelafiaDB,
  opts: SyncClientOptions & { keyProvider?: KeyProvider } = {},
): Promise<number> {
  const cursor = await readCursor(db)
  const pending = await db.accessLog.where('seq').above(cursor).limit(AUDIT_PUSH_BATCH_SIZE).toArray()

  if (pending.length === 0) return 0

  const dek = opts.keyProvider?.getDek()
  const syncFetch = createSyncFetch(opts)
  const events = await Promise.all(
    pending.map(async (row) => toWireEvent(await hydrateAccessLogEntry(dek, row))),
  )
  const res = await syncFetch('/api/v1/sync/audit', {
    method: 'POST',
    body: JSON.stringify({ events }),
  })
  if (!res.ok) throw new SyncHttpError(res.status, 'audit_push_failed')

  /**
   * Advance the cursor only once every event reached a durable verdict — i.e. nothing `failed`. A
   * transient fault holds the cursor so the whole batch re-sends next round (idempotent by id).
   * Permanently `rejected` events do not hold it — retrying would only re-reject them forever — but
   * their count is surfaced. Missing or non-numeric fields throw rather than default to 0.
   */
  let raw: unknown
  try {
    raw = await res.json()
  } catch {
    throw new SyncHttpError(res.status, 'audit_push_malformed')
  }
  const outcome = parseAuditPushResponseBody(raw)

  if (outcome.failed > 0) {
    // Hold the cursor: these events are not durable yet. Re-sent (idempotent) on the next push.
    reportEvent('audit.push_incomplete')
    return 0
  }
  if (outcome.rejected > 0) reportEvent('audit.push_incomplete')

  // The server stored these reads but could not tie the declared author to the proven session
  // (e.g. a deferred flush under the next clinician's session on a shared workstation, or rarely a
  // forgery). The record is kept either way; this only telemeters the trend as a closed counter
  // with no ids — admins see detail in the Access-attestation panel.
  if (outcome.unattested > 0) reportEvent('audit.identity_unattested')

  const maxSeq = pending.reduce((m, e) => Math.max(m, e.seq ?? 0), cursor)
  await writeCursor(db, maxSeq)
  return pending.length
}
