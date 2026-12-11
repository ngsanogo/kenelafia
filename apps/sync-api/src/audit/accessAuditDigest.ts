/**
 * The tamper-evidence digest of one `access_audit` row.
 *
 * ONE canonicalisation, used by three callers so they can never disagree:
 *   - the sync audit-batch insert (`sync/service.ts`),
 *   - the subject-erasure audit insert (`facility/service.ts`),
 *   - the verifier that recomputes and confronts (`accessAuditIntegrity.ts`).
 *
 * The digest is always computed over the row AS STORED — the insert paths feed it the row returned
 * by `INSERT ... RETURNING`, not the client's request — so the bytes the verifier later reads back
 * hash identically. A digest built from the request payload would drift from the stored row the
 * moment PostgreSQL normalised a value (a timestamp's timezone, a microsecond it keeps and the JS
 * Date drops), and every verification would then cry tampering on an untouched row.
 *
 * WHAT IS AND IS NOT COVERED (argued):
 *   - EXCLUDED `reason` — it is legitimately re-encryptable through the column-scoped
 *     UPDATE grant (a key rotation rewrites its ciphertext). Hashing it would report every
 *     rotation as tampering. `reason` integrity would need a keyed MAC, which is the non-repudiation
 *     boundary this feature deliberately does not cross.
 *   - EXCLUDED `received_at` — a server receipt timestamp, not part of the attested claim ("who did
 *     what to which record, and when it happened"). It also carries a DEFAULT now(), so binding the
 *     digest to it would force a round-trip read for no security gain.
 *   - COVERED: everything else, i.e. every field the application role cannot alter after insert.
 */
import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'

/**
 * The covered columns, in a FIXED order, as one SQL fragment. Both INSERT paths RETURNING it and the
 * verifier SELECTing it share this literal, so the shape the digest is computed from is defined in
 * exactly one place. Changing this list changes the digest of every future row — a deliberate,
 * reviewed act, never an incidental edit.
 */
export const ACCESS_AUDIT_DIGEST_COLUMNS =
  'id, site_id, device_id, user_id, user_id_attested, authoritative_user_id, action, target_type, target_id, emergency, at'

/**
 * A stored `access_audit` row, in the snake_case shape PostgreSQL returns. The insert paths pass the
 * `RETURNING` row and the verifier passes the `SELECT` row unchanged — no mapping layer that could
 * introduce a discrepancy between what is hashed on write and on read.
 */
export interface AccessAuditDigestRow {
  id: string
  site_id: string
  device_id: string
  user_id: string
  user_id_attested: string
  authoritative_user_id: string | null
  action: string
  target_type: string | null
  target_id: string | null
  emergency: boolean
  /** `timestamptz` — a Date from node-pg on both the RETURNING and the SELECT path. */
  at: Date | string
}

/**
 * The canonical string the digest is taken over. A fixed-order JSON tuple: field order is positional
 * (not key-derived, so a renamed column never silently reorders it), nulls are explicit, and JSON's
 * own escaping means no field value can forge a delimiter. `at` is normalised to a UTC ISO string so
 * the two node-pg reads — millisecond-precision Dates on both sides — canonicalise identically.
 */
export function accessAuditDigestInput(row: AccessAuditDigestRow): string {
  const atIso = row.at instanceof Date ? row.at.toISOString() : new Date(row.at).toISOString()
  return JSON.stringify([
    row.id,
    row.site_id,
    row.device_id,
    row.user_id,
    row.user_id_attested,
    row.authoritative_user_id ?? null,
    row.action,
    row.target_type ?? null,
    row.target_id ?? null,
    row.emergency === true,
    atIso,
  ])
}

/** SHA-256 of the canonical input, as a raw digest Buffer (stored/compared as BYTEA, not hex). */
export function computeAccessAuditDigest(row: AccessAuditDigestRow): Buffer {
  return createHash('sha256').update(accessAuditDigestInput(row), 'utf8').digest()
}

/**
 * Write the digest for a freshly-inserted `access_audit` row, in the CALLER's transaction. Both
 * insert paths call this inside the same savepoint/transaction as the audit INSERT: if it throws,
 * the surrounding rollback takes the audit row with it, so a row without its digest can never exist.
 * No `ON CONFLICT` guard — the id is a fresh audit-row id, so a collision here is a genuine anomaly
 * that must surface (as a failed insert the client retries), not be swallowed.
 */
async function insertAccessAuditDigest(client: PoolClient, row: AccessAuditDigestRow): Promise<void> {
  const digest = computeAccessAuditDigest(row)
  const at = row.at instanceof Date ? row.at : new Date(row.at)
  await client.query(
    'INSERT INTO access_audit_digest (id, site_id, at, digest) VALUES ($1, $2, $3, $4)',
    [row.id, row.site_id, at, digest],
  )
}

/** Who produced the event — a person at the keyboard, or an automated server path. */
type AccessAuditActorKind = 'user' | 'system'

/**
 * Field names that must never appear in `changed_fields`, even as names: credentials and sealed
 * blobs are not audit labels. Values are never stored in this column; this list is defence in depth
 * against a caller that forwards a patch key list without filtering.
 */
const CHANGED_FIELD_DENY = new Set([
  'passwordHash',
  'password',
  'token',
  'secret',
  'enc',
  'encPatch',
  'installationKey',
  'apiKey',
  'deviceToken',
  'personSession',
])

/** Sanitize field-name lists for the journal: strings only, deny-list, capped length. */
export function sanitizeChangedFields(fields: readonly string[] | null | undefined): string[] | null {
  if (!fields || fields.length === 0) return null
  const out: string[] = []
  for (const raw of fields) {
    if (typeof raw !== 'string') continue
    const name = raw.trim()
    if (!name || name.length > 64) continue
    if (CHANGED_FIELD_DENY.has(name)) continue
    if (!out.includes(name)) out.push(name)
    if (out.length >= 64) break
  }
  return out.length > 0 ? out : null
}

/**
 * Person-session correlation id: stable across renewals of the same password proof, never a token.
 * Shape `<userId>:<auth_time epoch seconds>`.
 */
export function accessAuditSessionId(userId: string, authTimeSec: number): string {
  return `${userId}:${authTimeSec}`
}

/** The columns of one `access_audit` row, in the shape the write paths supply. */
export interface AccessAuditRowInput {
  id: string
  siteId: string
  deviceId: string
  userId: string
  /** `'attested' | 'mismatch' | 'unbound'` — computed by the caller. */
  userIdAttested: string
  authoritativeUserId: string | null
  action: string
  targetType: string | null
  targetId: string | null
  emergency: boolean
  /**
   * Stored verbatim into the `reason` column. Free-text justification is PHI and MUST already
   * be ENCRYPTED by the caller (`encryptField`) — the helper never sees cleartext; `null` when there
   * is no reason. The digest deliberately excludes `reason`, so re-encryption on key rotation does
   * not read as tampering (see the header note).
   */
  reason: unknown
  at: Date | string
  /** Defaults to `'user'`. Not covered by the tamper digest. */
  actorKind?: AccessAuditActorKind
  /** Person-session correlation; never a bearer. Not covered by the tamper digest. */
  sessionId?: string | null
  /** Sync changeId or a fresh request UUID. Not covered by the tamper digest. */
  requestId?: string | null
  /** Field NAMES only — use {@link sanitizeChangedFields}. Not covered by the tamper digest. */
  changedFields?: string[] | null
}

/**
 * Insert ONE `access_audit` row and its tamper digest, atomically, in the caller's transaction —
 * the SINGLE owner of the pair (row + digest) and of the 12-column list.
 *
 * The three call sites (the sync audit batch, the subject-erasure trace, the data feed) would
 * otherwise each hand-write the same INSERT and the same follow-up `insertAccessAuditDigest`; a
 * schema change to `access_audit`, or a digest-step edit, applied to only some of them would let the
 * missed one write a row the tamper verifier rejects — corrupting exactly the journal §5 requires to
 * be reconstructible. Centralising both makes that class of drift impossible.
 *
 * `ON CONFLICT (id) DO NOTHING` serves the sync batch's idempotent re-send (a duplicate id already
 * carries its digest → return `null`, nothing to write); for callers that mint a fresh id it can
 * never fire, so it is behaviour-neutral there. Returns the stored row (for the digest that was just
 * written), or `null` on a swallowed conflict.
 */
export async function insertAccessAuditRow(
  client: PoolClient,
  row: AccessAuditRowInput,
): Promise<AccessAuditDigestRow | null> {
  const inserted = await client.query<AccessAuditDigestRow>(
    `INSERT INTO access_audit
       (id, site_id, device_id, user_id, user_id_attested, authoritative_user_id,
        action, target_type, target_id, emergency, reason, at,
        actor_kind, session_id, request_id, changed_fields)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT (id) DO NOTHING
     RETURNING ${ACCESS_AUDIT_DIGEST_COLUMNS}`,
    [
      row.id,
      row.siteId,
      row.deviceId,
      row.userId,
      row.userIdAttested,
      row.authoritativeUserId,
      row.action,
      row.targetType,
      row.targetId,
      row.emergency,
      row.reason,
      row.at,
      row.actorKind ?? 'user',
      row.sessionId ?? null,
      row.requestId ?? null,
      sanitizeChangedFields(row.changedFields),
    ],
  )
  const stored = inserted.rows[0] ?? null
  // Same transaction as the INSERT: a digest failure rolls the audit row back too, so a row without
  // its digest can never exist.
  if (stored) await insertAccessAuditDigest(client, stored)
  return stored
}
