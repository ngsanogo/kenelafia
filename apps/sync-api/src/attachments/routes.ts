import type pg from 'pg'
import { Hono, type Context } from 'hono'
import {
  attachmentObjectPrefix,
  attachmentUploadKey,
  canReadEntityWithRevokes,
  canWriteEntityWithRevokes,
  validateAttachmentCompleteRequest,
  validateAttachmentUploadUrlRequest,
  type AttachmentCompleteResponse,
  type ProblemCode,
  isUuidV4,
} from '@kenelafia/api-contract'
import { getAuth } from '../auth/auth.js'
import { requirePayloadKeyring } from '../config.js'
import { withTenant } from '../db/db.js'
import { loadUserRevokes } from '../sync/apply/authz.js'
import { attachmentTiedToSensitiveEncounter, mayReadSensitiveClinical } from '../sync/sensitiveAccess.js'
import {
  deleteAttachmentObjectsUnder,
  presignAttachmentDownload,
  presignAttachmentUpload,
} from '../storage/s3.js'
import { objectStorageEnabled } from '../storage/config.js'
import { problem, validationProblem } from '../runtime/problem.js'
import { log } from '../runtime/observability.js'
import { promoteAttachmentUpload, type PromotionRefusal } from './promote.js'

/** One problem code per refusal, so the reason an upload was not blessed reaches the client intact. */
const REFUSAL_PROBLEM: Record<Exclude<PromotionRefusal, 'superseded'>, ProblemCode> = {
  object_not_found: 'attachment.object_not_found',
  size_mismatch: 'attachment.size_mismatch',
  checksum_mismatch: 'attachment.checksum_mismatch',
  encryption_missing: 'attachment.encryption_missing',
  unavailable: 'storage.unavailable',
}

/**
 * SQL predicate: the Attachment entity is neither tombstoned nor erased on this site.
 *
 * `$1` is the site id and `$2` the attachment id. A deleted attachment's registration and bytes were
 * purged, so a registration or promotion that ignored the ENTITY would put erased bytes
 * back: a workstation that never received its `complete` answer retries `upload-url`, finds no row,
 * and re-registers what another workstation deleted. `entity_purges` covers an erasure that has
 * already stripped the row; its UNIQUE (site_id, entity_type, entity_id) serves the lookup, as the
 * entities primary key serves the other.
 */
const ATTACHMENT_ENTITY_IS_LIVE = `
  NOT EXISTS (
    SELECT 1 FROM entities e
    WHERE e.site_id = $1 AND e.entity_type = 'Attachment' AND e.id = $2::uuid
      AND (e.deleted_at IS NOT NULL OR e.purged_at IS NOT NULL))
  AND NOT EXISTS (
    SELECT 1 FROM entity_purges p
    WHERE p.site_id = $1 AND p.entity_type = 'Attachment' AND p.entity_id = $2::uuid)`

async function attachmentEntityIsDeleted(
  client: { query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }> },
  siteId: string,
  attachmentId: string,
): Promise<boolean> {
  const res = await client.query(`SELECT NOT (${ATTACHMENT_ENTITY_IS_LIVE}) AS deleted`, [
    siteId,
    attachmentId,
  ])
  return (res.rows[0] as { deleted: boolean }).deleted
}

function readyResponse(c: Context, objectKey: string): Response {
  const body: AttachmentCompleteResponse = {
    objectKey,
    status: 'ready',
    serverTime: new Date().toISOString(),
  }
  return c.json(body)
}

export function createAttachmentRoutes(pool: pg.Pool): Hono {
  const routes = new Hono()

  /**
   * The answer to any request about an attachment whose entity is deleted or erased: drop a
   * registration that raced in beside the purge, sweep whatever a still-valid presigned PUT left under
   * the prefix, and refuse with a terminal 410. Nothing about a forgotten attachment is kept "in case".
   */
  async function refuseDeleted(c: Context, siteId: string, attachmentId: string): Promise<Response> {
    await withTenant(pool, siteId, (client) =>
      client.query('DELETE FROM attachment_objects WHERE site_id = $1 AND attachment_id = $2', [
        siteId,
        attachmentId,
      ]),
    )
    const swept = await deleteAttachmentObjectsUnder(attachmentObjectPrefix(siteId, attachmentId))
    if (!swept.ok) log('warn', 'attachment_deleted_sweep_failed', { reason: swept.reason })
    return problem(c, 'attachment.deleted')
  }

  routes.post('/:attachmentId/upload-url', async (c) => {
    // Server-side RBAC. The attachment BINARY is PHI (X-rays,
    // scanned documents). `/entities/Attachment` is role-gated, but the file itself flowed through
    // here with only authentication — a Cashier or a role-less device could presign and
    // download it. Gate the content path by the same permission as the entity, BEFORE anything else
    // (do not even reveal storage state to an unauthorised caller). Fail-closed.
    // The person session was already required by the group (`personSessionScope`) — on
    // upload AND download: the bytes are PHI either way.
    const auth = getAuth(c)
    const writeRevoke = await withTenant(pool, auth.siteId, (client) =>
      loadUserRevokes(client, auth.siteId, auth.userId, requirePayloadKeyring()),
    )
    if (!canWriteEntityWithRevokes(auth.role, writeRevoke, 'Attachment')) {
      return problem(c, 'auth.role_required')
    }
    if (!objectStorageEnabled()) return problem(c, 'storage.disabled')
    const attachmentId = c.req.param('attachmentId')
    if (!isUuidV4(attachmentId))
      return validationProblem(c, [{ field: 'attachmentId', code: 'validation.invalid_uuid_v4' }])

    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateAttachmentUploadUrlRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)

    // Register (or re-register) the upload — but NEVER over a `ready` row. Its bytes were verified
    // and other workstations are downloading them; resetting it to `pending` would reopen the upload
    // and let the next PUT replace what they trust. One statement, so two concurrent
    // registrations cannot interleave a read and a write. And never for an attachment whose entity
    // was deleted or erased: the same statement refuses it, so the check and the write cannot
    // be split by a tombstone landing in between.
    const registration = await withTenant(pool, auth.siteId, async (client) => {
      const res = await client.query(
        `INSERT INTO attachment_objects
           (site_id, attachment_id, object_key, sha256, size_bytes, content_type, status)
         SELECT $1, $2, $3, $4, $5, $6, 'pending'
         WHERE ${ATTACHMENT_ENTITY_IS_LIVE}
         ON CONFLICT (site_id, attachment_id) DO UPDATE SET
           object_key = EXCLUDED.object_key,
           sha256 = EXCLUDED.sha256,
           size_bytes = EXCLUDED.size_bytes,
           content_type = EXCLUDED.content_type,
           status = 'pending',
           uploaded_at = NULL
         WHERE attachment_objects.status <> 'ready'`,
        [
          auth.siteId,
          attachmentId,
          attachmentUploadKey(auth.siteId, attachmentId),
          parsed.value.sha256.toLowerCase(),
          parsed.value.size,
          parsed.value.contentType,
        ],
      )
      if (res.rowCount === 1) return 'registered' as const
      // Nothing written: either the entity is gone (the WHERE refused the row) or the row is ready.
      return (await attachmentEntityIsDeleted(client, auth.siteId, attachmentId))
        ? ('deleted' as const)
        : ('already_ready' as const)
    })
    // 410, terminal: the workstation stops retrying and lets the tombstone or the purge feed remove
    // its local copy.
    if (registration === 'deleted') return refuseDeleted(c, auth.siteId, attachmentId)
    if (registration === 'already_ready') return problem(c, 'attachment.already_ready')

    const presigned = await presignAttachmentUpload(
      auth.siteId,
      attachmentId,
      parsed.value.contentType,
      parsed.value.size,
    )
    if (!presigned) return problem(c, 'storage.unavailable')

    return c.json({
      uploadUrl: presigned.uploadUrl,
      objectKey: presigned.objectKey,
      expiresAt: presigned.expiresAt,
    })
  })

  routes.post('/:attachmentId/complete', async (c) => {
    const auth = getAuth(c)
    const writeRevoke = await withTenant(pool, auth.siteId, (client) =>
      loadUserRevokes(client, auth.siteId, auth.userId, requirePayloadKeyring()),
    )
    if (!canWriteEntityWithRevokes(auth.role, writeRevoke, 'Attachment')) {
      return problem(c, 'auth.role_required')
    }
    if (!objectStorageEnabled()) return problem(c, 'storage.disabled')
    const attachmentId = c.req.param('attachmentId')
    if (!isUuidV4(attachmentId))
      return validationProblem(c, [{ field: 'attachmentId', code: 'validation.invalid_uuid_v4' }])

    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateAttachmentCompleteRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)

    const readRow = () =>
      withTenant(pool, auth.siteId, async (client) => {
        const res = await client.query<{
          object_key: string
          sha256: string
          size_bytes: string
          status: string
        }>(
          `SELECT object_key, sha256, size_bytes, status FROM attachment_objects
           WHERE site_id = $1 AND attachment_id = $2`,
          [auth.siteId, attachmentId],
        )
        return res.rows[0]
      })
    const row = await readRow()
    if (!row) {
      // Nothing registered means nothing under this prefix is served — typically an upload that
      // landed AFTER an erasure removed the registration (a presigned PUT stays valid for its TTL).
      // This caller has just told us such bytes exist; delete them now, or no purge ever will.
      const swept = await deleteAttachmentObjectsUnder(attachmentObjectPrefix(auth.siteId, attachmentId))
      if (!swept.ok) log('warn', 'attachment_orphan_sweep_failed', { reason: swept.reason })
      return problem(c, 'attachment.not_registered')
    }
    // Client self-check: catches a client contradicting itself between upload-url and complete.
    if (row.sha256.toLowerCase() !== parsed.value.sha256.toLowerCase()) {
      return problem(c, 'attachment.checksum_mismatch')
    }
    // A registration that outlived its entity — it raced in beside a tombstone — is not
    // promoted, and not answered `ready` either: those bytes are what the deletion removed.
    const deleted = await withTenant(pool, auth.siteId, (client) =>
      attachmentEntityIsDeleted(client, auth.siteId, attachmentId),
    )
    if (deleted) return refuseDeleted(c, auth.siteId, attachmentId)
    // Idempotent: the uploader whose first answer was lost must be able to finish. Nothing is read
    // or written — a verified object is never promoted twice.
    if (row.status === 'ready') return readyResponse(c, row.object_key)

    // Server-side integrity, size, digest and at-rest encryption: see promote.ts for
    // why the verified bytes live at a key no client can write.
    const outcome = await promoteAttachmentUpload(
      { siteId: auth.siteId, attachmentId, sha256: row.sha256, size: Number(row.size_bytes) },
      (verifiedKey) =>
        withTenant(pool, auth.siteId, async (client) => {
          // Compare-and-set: still pending AND still this digest. The digest is the only thing tying
          // the verified object to this row; if a re-registration changed it meanwhile, committing
          // would point the row at bytes it did not register.
          // …and still a LIVE attachment: a tombstone or an erasure that committed while the
          // bytes were being verified must not end with them promoted and served.
          const res = await client.query(
            `UPDATE attachment_objects SET status = 'ready', object_key = $3, uploaded_at = now()
             WHERE site_id = $1 AND attachment_id = $2 AND status = 'pending' AND sha256 = $4
               AND ${ATTACHMENT_ENTITY_IS_LIVE}`,
            [auth.siteId, attachmentId, verifiedKey, row.sha256],
          )
          return res.rowCount === 1
        }),
    )
    if (outcome.ok) return readyResponse(c, outcome.objectKey)
    if (outcome.refusal !== 'superseded') return problem(c, REFUSAL_PROBLEM[outcome.refusal])

    // The bytes checked out but the row moved first. A deletion that committed meanwhile wins.
    const deletedMeanwhile = await withTenant(pool, auth.siteId, (client) =>
      attachmentEntityIsDeleted(client, auth.siteId, attachmentId),
    )
    if (deletedMeanwhile) return refuseDeleted(c, auth.siteId, attachmentId)
    // Otherwise another request moved the row. Say what it moved to.
    const now = await readRow()
    if (!now) return problem(c, 'attachment.not_registered')
    if (now.status === 'ready' && now.sha256 === row.sha256) return readyResponse(c, now.object_key)
    return problem(
      c,
      now.status === 'ready' ? 'attachment.already_ready' : 'attachment.checksum_mismatch',
    )
  })

  routes.get('/:attachmentId/download-url', async (c) => {
    // The binary is PHI: reading it needs clinical:read, exactly like the Attachment entity,
    // after subtracting the caller's live UserPolicy revokes (same gate as /sync/entities).
    const auth = getAuth(c)
    const revoke = await withTenant(pool, auth.siteId, (client) =>
      loadUserRevokes(client, auth.siteId, auth.userId, requirePayloadKeyring()),
    )
    if (!canReadEntityWithRevokes(auth.role, revoke, 'Attachment')) {
      return problem(c, 'auth.role_required')
    }
    if (!objectStorageEnabled()) return problem(c, 'storage.disabled')
    const attachmentId = c.req.param('attachmentId')
    if (!isUuidV4(attachmentId))
      return validationProblem(c, [{ field: 'attachmentId', code: 'validation.invalid_uuid_v4' }])
    if (!mayReadSensitiveClinical(auth.role, revoke)) {
      const tied = await withTenant(pool, auth.siteId, (client) =>
        attachmentTiedToSensitiveEncounter(client, auth.siteId, attachmentId, requirePayloadKeyring()),
      )
      if (tied) return problem(c, 'auth.role_required')
    }

    const read = await withTenant(pool, auth.siteId, async (client) => {
      const res = await client.query<{ status: string; object_key: string }>(
        `SELECT status, object_key FROM attachment_objects WHERE site_id = $1 AND attachment_id = $2`,
        [auth.siteId, attachmentId],
      )
      return {
        row: res.rows[0],
        deleted: await attachmentEntityIsDeleted(client, auth.siteId, attachmentId),
      }
    })
    // A ready row can outlive its entity when the post-commit purge could not reach the store: the
    // deletion still wins, and this request finishes the purge instead of serving the bytes.
    if (read.deleted) return refuseDeleted(c, auth.siteId, attachmentId)
    const row = read.row
    if (row?.status !== 'ready') return problem(c, 'attachment.not_ready')

    // The key the row was committed with — the verified object, never the upload key.
    const presigned = await presignAttachmentDownload(row.object_key)
    if (!presigned) return problem(c, 'storage.unavailable')
    return c.json(presigned)
  })

  return routes
}
