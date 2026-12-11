/**
 * Facility access review persistence: each review, its decisions, and the roster export.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  isAccountIdle,
  type AccessReviewRequest,
  type ProblemCode,
  type SiteSecuritySettings,
} from '@kenelafia/api-contract'
import { csvField } from '@kenelafia/core/csv'
import { entitlementReviewOverdue } from '@kenelafia/domain/entitlementReview'
import { insertAccessAuditRow } from './accessAuditDigest.js'
import { withTenant } from '../db/db.js'

export interface EntitlementReviewRow {
  reviewId: string
  reviewedBy: string
  reviewedAt: string
  /** The accounts the reviewer kept. */
  subjectUserIds: string[]
  /** The accounts whose access the reviewer removed. */
  removedUserIds: string[]
  note?: string
}

interface ReviewDbRow {
  review_id: string
  reviewed_by: string
  reviewed_at: Date
  subject_user_ids: string[]
  removed_user_ids: string[]
  note: string | null
}

const REVIEW_COLUMNS = 'review_id, reviewed_by, reviewed_at, subject_user_ids, removed_user_ids, note'

function reviewRow(row: ReviewDbRow): EntitlementReviewRow {
  return {
    reviewId: row.review_id,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at.toISOString(),
    subjectUserIds: row.subject_user_ids,
    removedUserIds: row.removed_user_ids,
    note: row.note ?? undefined,
  }
}

async function latestReviewIn(
  client: pg.PoolClient,
  siteId: string,
): Promise<EntitlementReviewRow | null> {
  const { rows } = await client.query<ReviewDbRow>(
    `SELECT ${REVIEW_COLUMNS} FROM entitlement_reviews
      WHERE site_id = $1 ORDER BY reviewed_at DESC LIMIT 1`,
    [siteId],
  )
  return rows[0] ? reviewRow(rows[0]) : null
}

export async function latestEntitlementReview(
  pool: pg.Pool,
  siteId: string,
): Promise<EntitlementReviewRow | null> {
  return withTenant(pool, siteId, (client) => latestReviewIn(client, siteId))
}

/**
 * Record a review in which every account still open has its decision (ADR 0002). Refused whole,
 * recording nothing, when an open account has none (`review.incomplete`), or when a decision names
 * an account this facility does not hold, or keeps one already closed (`review.unknown_account`).
 * A removed account may already be closed: its deactivation travels through the sync, and may
 * arrive before the review does.
 */
export async function recordEntitlementReview(
  pool: pg.Pool,
  siteId: string,
  reviewedBy: string,
  request: AccessReviewRequest,
): Promise<{ ok: true; review: EntitlementReviewRow } | { ok: false; code: ProblemCode }> {
  return withTenant(pool, siteId, async (client) => {
    const { rows: accounts } = await client.query<{ user_id: string; deactivated_at: Date | null }>(
      'SELECT user_id, deactivated_at FROM facility_users WHERE site_id = $1',
      [siteId],
    )
    const open = new Set(accounts.filter((a) => a.deactivated_at === null).map((a) => a.user_id))
    const known = new Set(accounts.map((a) => a.user_id))
    const kept = request.decisions.filter((d) => d.decision === 'keep').map((d) => d.userId)
    const removed = request.decisions.filter((d) => d.decision === 'remove').map((d) => d.userId)
    if (removed.some((id) => !known.has(id)) || kept.some((id) => !open.has(id))) {
      return { ok: false, code: 'review.unknown_account' }
    }
    const decided = new Set([...kept, ...removed])
    if ([...open].some((id) => !decided.has(id))) return { ok: false, code: 'review.incomplete' }

    const { rows } = await client.query<ReviewDbRow>(
      `INSERT INTO entitlement_reviews
         (site_id, review_id, reviewed_by, subject_user_ids, removed_user_ids, note)
       VALUES ($1, $2, $3, $4::uuid[], $5::uuid[], $6)
       RETURNING ${REVIEW_COLUMNS}`,
      [siteId, randomUUID(), reviewedBy, kept, removed, request.note ?? null],
    )
    return { ok: true, review: reviewRow(rows[0]) }
  })
}

/** Who is downloading the review — used to journal the download in the same transaction. */
export interface EntitlementExportReader {
  siteId: string
  deviceId: string
  userId: string
  sessionId: string | null
}

interface EntitlementExportRow {
  userId: string
  username: string
  name: string
  role: string
  status: 'active' | 'deactivated'
  deactivatedAt: string | null
  /** The last day the person may sign in, or null for no end. */
  accessEndsOn: string | null
  /** The last password the server accepted from the person, or null when there was none. */
  lastSuccessfulLoginAt: string | null
  /** The server refuses the account for going unused (ADR 0004). */
  idle: boolean
  mfaMode: string
  totpEnrolled: boolean
  /** True when the latest review kept the account. */
  inLatestReview: boolean
  /** What the latest review decided for the account, or null when it was not under review. */
  latestDecision: 'kept' | 'removed' | null
}

export interface EntitlementExport {
  siteId: string
  generatedAt: string
  latestReview: EntitlementReviewRow | null
  overdue: boolean
  users: EntitlementExportRow[]
}

/**
 * The facility's whole roster with its attestation state, for an auditor or a client: one row per
 * account (deactivated ones included — they are part of who ever held an entitlement), the role,
 * the second-factor state, and what the latest review decided for it.
 *
 * Read under the facility's tenant context and journaled (`entitlement-review.export`) in the same
 * transaction as the read. Carries no password hash, no secret and no patient data.
 */
export async function exportEntitlements(
  pool: pg.Pool,
  reader: EntitlementExportReader,
  security: SiteSecuritySettings,
  nowMs: number = Date.now(),
): Promise<EntitlementExport> {
  return withTenant(pool, reader.siteId, async (client) => {
    const users = await client.query<{
      user_id: string
      username: string
      name: string
      role: string
      deactivated_at: Date | null
      access_ends_on: string | null
      last_successful_login_at: Date | null
      last_active_at: Date
      mfa_mode: string
      totp_enrolled_at: Date | null
    }>(
      `SELECT user_id, username, name, role, deactivated_at, access_ends_on::text AS access_ends_on,
              last_successful_login_at,
              GREATEST(last_successful_login_at, idle_clock_started_at) AS last_active_at,
              mfa_mode, totp_enrolled_at
         FROM facility_users WHERE site_id = $1 ORDER BY lower(username), user_id`,
      [reader.siteId],
    )
    const latestReview = await latestReviewIn(client, reader.siteId)
    const kept = new Set(latestReview?.subjectUserIds ?? [])
    const removed = new Set(latestReview?.removedUserIds ?? [])

    await insertAccessAuditRow(client, {
      id: randomUUID(),
      siteId: reader.siteId,
      deviceId: reader.deviceId,
      userId: reader.userId,
      userIdAttested: 'attested',
      authoritativeUserId: reader.userId,
      action: 'entitlement-review.export',
      targetType: 'entitlement_review',
      targetId: null,
      emergency: false,
      reason: null,
      at: new Date().toISOString(),
      actorKind: 'user',
      sessionId: reader.sessionId,
      requestId: randomUUID(),
      changedFields: null,
    })

    return {
      siteId: reader.siteId,
      generatedAt: new Date().toISOString(),
      latestReview,
      overdue: entitlementReviewOverdue(latestReview?.reviewedAt),
      users: users.rows.map((u) => ({
        userId: u.user_id,
        username: u.username,
        name: u.name,
        role: u.role,
        status: u.deactivated_at ? 'deactivated' : 'active',
        deactivatedAt: u.deactivated_at ? u.deactivated_at.toISOString() : null,
        accessEndsOn: u.access_ends_on,
        lastSuccessfulLoginAt: u.last_successful_login_at?.toISOString() ?? null,
        idle: isAccountIdle(
          { role: u.role, lastActiveMs: u.last_active_at.getTime() },
          security.inactiveAccountDays,
          nowMs,
        ),
        mfaMode: u.mfa_mode,
        totpEnrolled: u.totp_enrolled_at != null,
        inLatestReview: kept.has(u.user_id),
        latestDecision: kept.has(u.user_id) ? 'kept' : removed.has(u.user_id) ? 'removed' : null,
      })),
    }
  })
}

export function entitlementExportCsv(data: EntitlementExport): string {
  const header = [
    'userId',
    'username',
    'name',
    'role',
    'status',
    'deactivatedAt',
    'accessEndsOn',
    'lastSuccessfulLoginAt',
    'idle',
    'mfaMode',
    'totpEnrolled',
    'inLatestReview',
    'latestDecision',
    'latestReviewAt',
  ]
  const lines = [header.join(',')]
  for (const u of data.users) {
    lines.push(
      [
        u.userId,
        u.username,
        u.name,
        u.role,
        u.status,
        u.deactivatedAt ?? '',
        u.accessEndsOn ?? '',
        u.lastSuccessfulLoginAt ?? '',
        u.idle ? 'true' : 'false',
        u.mfaMode,
        u.totpEnrolled ? 'true' : 'false',
        u.inLatestReview ? 'true' : 'false',
        u.latestDecision ?? '',
        data.latestReview?.reviewedAt ?? '',
      ]
        .map((cell) => csvField(cell))
        .join(','),
    )
  }
  return `${lines.join('\n')}\n`
}
