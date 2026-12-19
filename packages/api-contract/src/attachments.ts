/** Wire types for attachment binary sync (S3-compatible object storage v2). */

import type { ValidationErrorCode } from './problems.js'
import type { ValidationResult } from './validation.js'

export interface AttachmentUploadUrlRequest {
  sha256: string
  size: number
  contentType: string
}

export interface AttachmentUploadUrlResponse {
  uploadUrl: string
  /** The key `uploadUrl` writes: the attachment's UPLOAD key, never the key it is served from. */
  objectKey: string
  expiresAt: string
}

export interface AttachmentCompleteRequest {
  sha256: string
}

export interface AttachmentCompleteResponse {
  /** The VERIFIED key the server wrote after checking the bytes — what `download-url` serves. */
  objectKey: string
  status: 'ready'
  serverTime: string
}

export interface AttachmentDownloadUrlResponse {
  downloadUrl: string
  /** The verified key being served, so a downloading workstation records the real one. */
  objectKey: string
  expiresAt: string
}

const SHA256_HEX = /^[0-9a-f]{64}$/i

/** Named rather than inline, so each limit is greppable and stated once. */
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
const MAX_CONTENT_TYPE_LENGTH = 128

/**
 * The ONLY media type an attachment upload may declare.
 *
 * What travels to the object store is never the file: it is a DEK-sealed envelope, declared as
 * `application/octet-stream` by `apps/web/src/sync/attachmentSync.ts`. An allowlist containing
 * `application/pdf` or an image type would authorise a value that can only ever be a lie about the
 * bytes, re-opening a stored-XSS-by-content-type vector on the storage origin. The clinical types
 * the product accepts are enforced where the real file exists instead: on the workstation, in
 * `ACCEPTED_ATTACHMENT_TYPES` (`apps/web/src/repo/attachments.ts`), before the bytes are sealed.
 *
 * A set rather than a bare constant so a future second envelope format is a one-line addition and
 * cannot be smuggled in as a loosened comparison.
 */
const ACCEPTED_UPLOAD_CONTENT_TYPES: ReadonlySet<string> = new Set(['application/octet-stream'])

/**
 * The media type without its parameters, lowercased — `text/html; charset=utf-8` → `text/html`.
 *
 * Matching the raw string would let `application/octet-stream; x=<anything>` differ from the
 * allowlisted value, and matching only the prefix would let `application/octet-stream-evil`
 * through. Same normalisation as `safePreviewType` on the client, on purpose: two places deciding
 * "is this type what it claims" must not disagree about what the type IS.
 */
function mediaTypeEssence(contentType: string): string {
  return contentType.split(';')[0].trim().toLowerCase()
}

/** Same shape as every other validator in this package — one result type, one contract. */
function fail<T>(field: string, code: ValidationErrorCode): ValidationResult<T> {
  return { ok: false, errors: [{ field, code }] }
}

export function validateAttachmentUploadUrlRequest(
  raw: unknown,
): ValidationResult<AttachmentUploadUrlRequest> {
  if (!raw || typeof raw !== 'object') return fail('body', 'validation.required')
  const o = raw as Record<string, unknown>
  const sha256 = typeof o.sha256 === 'string' ? o.sha256.trim() : ''
  if (!SHA256_HEX.test(sha256)) return fail('sha256', 'validation.invalid_format')
  const size = typeof o.size === 'number' ? o.size : Number.NaN
  if (!Number.isFinite(size) || size <= 0 || size > MAX_ATTACHMENT_BYTES) {
    return fail('size', 'validation.invalid_integer')
  }
  const contentType = typeof o.contentType === 'string' ? o.contentType.trim() : ''
  // Length first: the allowlist below is a set lookup, and bounding the input before normalising it
  // keeps an absurdly long header from being parsed at all.
  if (!contentType || contentType.length > MAX_CONTENT_TYPE_LENGTH) {
    return fail('contentType', 'validation.invalid_format')
  }
  if (!ACCEPTED_UPLOAD_CONTENT_TYPES.has(mediaTypeEssence(contentType))) {
    return fail('contentType', 'validation.invalid_format')
  }
  return { ok: true, value: { sha256, size: Math.floor(size), contentType } }
}

export function validateAttachmentCompleteRequest(
  raw: unknown,
): ValidationResult<AttachmentCompleteRequest> {
  if (!raw || typeof raw !== 'object') return fail('body', 'validation.required')
  const sha256 =
    typeof (raw as { sha256?: unknown }).sha256 === 'string'
      ? (raw as { sha256: string }).sha256.trim()
      : ''
  if (!SHA256_HEX.test(sha256)) return fail('sha256', 'validation.invalid_format')
  return { ok: true, value: { sha256 } }
}

/**
 * Object-store layout of ONE attachment — the SSOT for client, server and tests.
 *
 * Two keys, because two parties write and only one of them may be believed:
 *
 * - the UPLOAD key is the only key a workstation can write, through a presigned PUT. That URL stays
 *   valid for its whole TTL and S3 has no "write once", so a second PUT with different bytes of the
 *   same length is accepted. Nothing is ever served from this key.
 * - the VERIFIED key is written only by the server, after it has read the upload back, hashed it and
 *   matched the registered digest. It is named by that digest, so every write to it carries the
 *   same bytes: a retried or concurrent `complete` can only rewrite identical content.
 *
 * Both sit under {@link attachmentObjectPrefix}, which is what erasure deletes: whatever a crash or a
 * race leaves behind for this attachment is still inside the prefix the purge lists.
 */
export function attachmentObjectPrefix(siteId: string, attachmentId: string): string {
  // No trailing slash, on purpose: it also covers the single key this layout replaced
  // (`<site>/attachments/<id>`). Attachment ids are fixed-length UUIDs, so this prefix can never
  // match a different attachment.
  return `${siteId}/attachments/${attachmentId}`
}

/** Every attachment object of a site — what offboarding erases. The slash keeps `site-a` off `site-ab`. */
export function siteAttachmentsPrefix(siteId: string): string {
  return `${siteId}/attachments/`
}

/** The key a presigned upload writes. See {@link attachmentObjectPrefix}. */
export function attachmentUploadKey(siteId: string, attachmentId: string): string {
  return `${attachmentObjectPrefix(siteId, attachmentId)}/upload`
}

/** The key the server writes after verification, named by the registered digest. */
export function attachmentVerifiedKey(siteId: string, attachmentId: string, sha256: string): string {
  return `${attachmentObjectPrefix(siteId, attachmentId)}/sha256-${sha256.toLowerCase()}`
}
