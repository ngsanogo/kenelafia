/**
 * Facility verification desk — deposit, promote, list and download justificatifs.
 * Platform operator marks the site verified only after at least one document is ready.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import type {
  ProblemCode,
  VerificationDocumentKind,
  VerificationDocumentSummary,
  VerificationDocumentUploadUrlRequest,
} from '@kenelafia/api-contract'
import { verificationDocumentPrefix, verificationDocumentUploadKey } from '@kenelafia/api-contract'
import { asTenant, withTenant, withTransaction } from '../db/db.js'
import { writePlatformAudit } from '../platform/audit.js'
import {
  deleteAttachmentObjectsUnder,
  presignAttachmentDownload,
  presignVerificationDocumentUpload,
} from '../storage/s3.js'
import { objectStorageEnabled } from '../storage/config.js'
import { promoteVerificationDocumentUpload, type VerificationPromotionRefusal } from './promote.js'
import { log } from '../runtime/observability.js'

const VERIFICATION_PROMOTION_PROBLEM: Record<
  Exclude<VerificationPromotionRefusal, 'superseded'>,
  ProblemCode
> = {
  object_not_found: 'attachment.object_not_found',
  size_mismatch: 'attachment.size_mismatch',
  checksum_mismatch: 'attachment.checksum_mismatch',
  encryption_missing: 'attachment.encryption_missing',
  unavailable: 'storage.unavailable',
}

interface DocRow {
  id: string
  kind: string
  file_name: string
  content_type: string
  size_bytes: string
  status: string
  created_at: Date
  ready_at: Date | null
  object_key: string
  sha256: string
}

function toSummary(row: DocRow): VerificationDocumentSummary {
  return {
    documentId: row.id,
    kind: row.kind as VerificationDocumentKind,
    fileName: row.file_name,
    contentType: row.content_type,
    sizeBytes: Number(row.size_bytes),
    status: row.status as 'pending' | 'ready',
    createdAt: row.created_at.toISOString(),
    readyAt: row.ready_at ? row.ready_at.toISOString() : null,
  }
}

async function siteIsVerified(pool: pg.Pool, siteId: string): Promise<boolean | null> {
  const { rows } = await pool.query<{ verified_at: Date | null }>(
    `SELECT verified_at FROM sites WHERE id = $1 AND status != 'deleted'`,
    [siteId],
  )
  if (rows.length === 0) return null
  return rows[0].verified_at != null
}

export async function countReadyVerificationDocuments(pool: pg.Pool, siteId: string): Promise<number> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM site_verification_documents
        WHERE site_id = $1 AND status = 'ready'`,
      [siteId],
    ),
  )
  return Number(rows[0]?.n ?? 0)
}

export async function listVerificationDocuments(
  pool: pg.Pool,
  siteId: string,
): Promise<VerificationDocumentSummary[]> {
  const { rows } = await withTenant(pool, siteId, (client) =>
    client.query<DocRow>(
      `SELECT id, kind, file_name, content_type, size_bytes::text, status, created_at, ready_at,
              object_key, sha256
         FROM site_verification_documents
        WHERE site_id = $1
        ORDER BY created_at ASC`,
      [siteId],
    ),
  )
  return rows.map(toSummary)
}

/**
 * The platform-journal entry of an operator's act on the desk — ids and the document kind, never the
 * file name or its bytes. A facility member's deposit is not an operator act and writes
 * none here.
 */
async function journalOperatorAct(
  client: pg.PoolClient,
  operatorId: string,
  action:
    | 'site.verification-document-upload'
    | 'site.verification-document-complete'
    | 'site.verification-document-download',
  siteId: string,
  document: { documentId: string; kind: string },
): Promise<void> {
  await writePlatformAudit(client, operatorId, action, siteId, {
    documentId: document.documentId,
    kind: document.kind,
  })
}

export async function beginVerificationDocumentUpload(
  pool: pg.Pool,
  siteId: string,
  input: VerificationDocumentUploadUrlRequest,
  actor: { userId: string } | { operatorId: string },
): Promise<
  | { ok: true; documentId: string; uploadUrl: string; objectKey: string; expiresAt: string }
  | { ok: false; code: ProblemCode }
> {
  if (!objectStorageEnabled()) return { ok: false, code: 'storage.disabled' }
  const verified = await siteIsVerified(pool, siteId)
  if (verified === null) return { ok: false, code: 'site.not_found' }
  if (verified) return { ok: false, code: 'verification.already_verified' }

  const documentId = randomUUID()
  const objectKey = verificationDocumentUploadKey(siteId, documentId)
  const userId = 'userId' in actor ? actor.userId : null
  const operatorId = 'operatorId' in actor ? actor.operatorId : null

  await withTransaction(pool, async (client) => {
    await asTenant(client, siteId, (tenant) =>
      tenant.query(
        `INSERT INTO site_verification_documents
           (id, site_id, kind, file_name, content_type, size_bytes, sha256, object_key, status,
            uploaded_by_user_id, uploaded_by_operator_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10)`,
        [
          documentId,
          siteId,
          input.kind,
          input.fileName,
          input.contentType,
          input.size,
          input.sha256,
          objectKey,
          userId,
          operatorId,
        ],
      ),
    )
    if (operatorId) {
      await journalOperatorAct(client, operatorId, 'site.verification-document-upload', siteId, {
        documentId,
        kind: input.kind,
      })
    }
  })

  const presigned = await presignVerificationDocumentUpload(
    siteId,
    documentId,
    input.contentType,
    input.size,
  )
  if (!presigned) {
    await withTenant(pool, siteId, (client) =>
      client.query(`DELETE FROM site_verification_documents WHERE site_id = $1 AND id = $2`, [
        siteId,
        documentId,
      ]),
    )
    return { ok: false, code: 'storage.unavailable' }
  }
  return {
    ok: true,
    documentId,
    uploadUrl: presigned.uploadUrl,
    objectKey: presigned.objectKey,
    expiresAt: presigned.expiresAt,
  }
}

export async function completeVerificationDocumentUpload(
  pool: pg.Pool,
  siteId: string,
  documentId: string,
  sha256: string,
  /** Set when the platform operator completes it: the promotion and its journal entry commit together. */
  operator?: { operatorId: string },
): Promise<{ ok: true; document: VerificationDocumentSummary } | { ok: false; code: ProblemCode }> {
  if (!objectStorageEnabled()) return { ok: false, code: 'storage.disabled' }

  const registered = await withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<DocRow>(
      `SELECT id, kind, file_name, content_type, size_bytes::text, status, created_at, ready_at,
              object_key, sha256
         FROM site_verification_documents
        WHERE site_id = $1 AND id = $2`,
      [siteId, documentId],
    )
    return rows[0] ?? null
  })
  if (!registered) return { ok: false, code: 'verification.not_found' }
  if (registered.status === 'ready') return { ok: false, code: 'verification.already_ready' }
  if (registered.sha256 !== sha256.toLowerCase()) {
    return { ok: false, code: 'attachment.checksum_mismatch' }
  }

  const promoted = await promoteVerificationDocumentUpload(
    {
      siteId,
      documentId,
      sha256: registered.sha256,
      size: Number(registered.size_bytes),
    },
    async (verifiedKey) =>
      withTransaction(pool, async (client) => {
        const { rowCount } = await asTenant(client, siteId, (tenant) =>
          tenant.query(
            `UPDATE site_verification_documents
                SET status = 'ready', object_key = $3, ready_at = now()
              WHERE site_id = $1 AND id = $2 AND status = 'pending' AND sha256 = $4`,
            [siteId, documentId, verifiedKey, registered.sha256],
          ),
        )
        const promotedNow = (rowCount ?? 0) > 0
        if (promotedNow && operator) {
          await journalOperatorAct(
            client,
            operator.operatorId,
            'site.verification-document-complete',
            siteId,
            { documentId, kind: registered.kind },
          )
        }
        return promotedNow
      }),
  )
  if (!promoted.ok) {
    if (promoted.refusal === 'superseded') {
      return { ok: false, code: 'verification.already_ready' }
    }
    return { ok: false, code: VERIFICATION_PROMOTION_PROBLEM[promoted.refusal] }
  }

  const documents = await listVerificationDocuments(pool, siteId)
  const document = documents.find((d) => d.documentId === documentId)
  if (!document) return { ok: false, code: 'verification.not_found' }
  return { ok: true, document }
}

/**
 * A pre-signed download of a ready document. Only the platform operator reads the desk's files, and
 * the read is journalled BEFORE the URL is handed out: a failed journal write refuses the download.
 */
export async function downloadVerificationDocument(
  pool: pg.Pool,
  siteId: string,
  documentId: string,
  operator: { operatorId: string },
): Promise<
  | {
      ok: true
      downloadUrl: string
      objectKey: string
      expiresAt: string
      fileName: string
      contentType: string
    }
  | { ok: false; code: ProblemCode }
> {
  if (!objectStorageEnabled()) return { ok: false, code: 'storage.disabled' }
  const row = await withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<DocRow>(
      `SELECT id, kind, file_name, content_type, size_bytes::text, status, created_at, ready_at,
              object_key, sha256
         FROM site_verification_documents
        WHERE site_id = $1 AND id = $2`,
      [siteId, documentId],
    )
    return rows[0] ?? null
  })
  if (!row) return { ok: false, code: 'verification.not_found' }
  if (row.status !== 'ready') return { ok: false, code: 'verification.not_ready' }
  const presigned = await presignAttachmentDownload(row.object_key)
  if (!presigned) return { ok: false, code: 'storage.unavailable' }
  await withTransaction(pool, (client) =>
    journalOperatorAct(client, operator.operatorId, 'site.verification-document-download', siteId, {
      documentId,
      kind: row.kind,
    }),
  )
  return {
    ok: true,
    downloadUrl: presigned.downloadUrl,
    objectKey: presigned.objectKey,
    expiresAt: presigned.expiresAt,
    fileName: row.file_name,
    contentType: row.content_type,
  }
}

export async function deletePendingVerificationDocument(
  pool: pg.Pool,
  siteId: string,
  documentId: string,
): Promise<{ ok: true } | { ok: false; code: ProblemCode }> {
  const verified = await siteIsVerified(pool, siteId)
  if (verified === null) return { ok: false, code: 'site.not_found' }
  if (verified) return { ok: false, code: 'verification.already_verified' }

  const deleted = await withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `DELETE FROM site_verification_documents
        WHERE site_id = $1 AND id = $2 AND status = 'pending'
        RETURNING id`,
      [siteId, documentId],
    )
    return rows[0] ?? null
  })
  if (!deleted) return { ok: false, code: 'verification.not_found' }
  const swept = await deleteAttachmentObjectsUnder(verificationDocumentPrefix(siteId, documentId))
  if (!swept.ok) log('warn', 'verification_pending_sweep_failed', { reason: swept.reason })
  return { ok: true }
}
