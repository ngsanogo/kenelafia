import { createHash } from 'node:crypto'
import { attachmentUploadKey, attachmentVerifiedKey } from '@kenelafia/api-contract'
import {
  deleteAttachmentObject,
  getS3Config,
  readAttachmentObject,
  writeAttachmentObject,
  type S3DeleteOutcome,
  type S3ReadOutcome,
  type S3WriteOutcome,
} from '../storage/s3.js'
import { log } from '../runtime/observability.js'

/** What `upload-url` registered for this attachment. */
export interface PromotionInput {
  siteId: string
  attachmentId: string
  /** Hex SHA-256 of the sealed envelope, as registered. */
  sha256: string
  size: number
}

/**
 * Why a promotion did not end in a `ready` row. Every value but `superseded` maps to exactly one
 * problem code in the route, so the reason survives to the client and the log. `superseded` means
 * the bytes checked out but the registration changed before the row could be committed — the route
 * re-reads the row to say what it changed into.
 */
export type PromotionRefusal =
  | 'object_not_found'
  | 'size_mismatch'
  | 'checksum_mismatch'
  | 'encryption_missing'
  | 'unavailable'
  | 'superseded'

export type PromotionOutcome = { ok: true; objectKey: string } | { ok: false; refusal: PromotionRefusal }

/**
 * The object-store operations a promotion needs, injected so every branch is proven without a live
 * store (same seam as `AttachmentPurgeDeps`). Production passes {@link REAL_DEPS}.
 */
export interface PromotionDeps {
  read: (objectKey: string, maxBytes: number) => Promise<S3ReadOutcome>
  write: (objectKey: string, bytes: Uint8Array) => Promise<S3WriteOutcome>
  remove: (objectKey: string) => Promise<S3DeleteOutcome>
  /** The at-rest algorithm the bucket must apply, or `null` when no store is configured. */
  expectedEncryption: () => string | null
}

// Arrow wrappers, not the functions themselves: each call resolves the live module binding, so an
// integration test can stand in for ONE store operation (`vi.spyOn(s3, 'writeAttachmentObject')`)
// while every other step still runs against the real RustFS.
const REAL_DEPS: PromotionDeps = {
  read: (objectKey, maxBytes) => readAttachmentObject(objectKey, maxBytes),
  write: (objectKey, bytes) => writeAttachmentObject(objectKey, bytes),
  remove: (objectKey) => deleteAttachmentObject(objectKey),
  expectedEncryption: () => getS3Config()?.sseAlgorithm ?? null,
}

/**
 * Turn a workstation's upload into the attachment's verified object.
 *
 * The upload key stays writable through its presigned URL for the whole TTL, and S3 cannot make a
 * key write-once, so no check performed ON that key holds a moment later: a second PUT of different
 * bytes of the same length can be accepted. The fix is not a better check of that key, it is a
 * different key:
 *
 *   1. read the upload back ONCE — the bytes checked are the bytes kept;
 *   2. require the registered size and SHA-256 of exactly those bytes;
 *   3. write them to the VERIFIED key — no client can write it, and it is named by the digest — and
 *      require the store's own answer to that write to report the bucket's encryption;
 *   4. `commit` the row (a compare-and-set the route owns: `pending` AND still this digest);
 *   5. only then drop the upload.
 *
 * Nothing here deletes the verified key, on purpose. It is shared by every promotion of the same
 * digest, and a concurrent promotion may already have committed it; a destructive cleanup on one
 * request's failure could remove the object another request is serving. An uncommitted or refused
 * verified object is never served (the row is not `ready`), and erasure deletes the whole prefix.
 */
export async function promoteAttachmentUpload(
  input: PromotionInput,
  commit: (verifiedKey: string) => Promise<boolean>,
  deps: PromotionDeps = REAL_DEPS,
): Promise<PromotionOutcome> {
  const uploadKey = attachmentUploadKey(input.siteId, input.attachmentId)
  const read = await deps.read(uploadKey, input.size)
  if (!read.ok) {
    if (read.reason === 'not_found') return { ok: false, refusal: 'object_not_found' }
    if (read.reason === 'too_large') return { ok: false, refusal: 'size_mismatch' }
    // A timeout, a refusal or a dead store — NOT a missing object. Answering 404 would send an
    // operator looking for bytes that may be sitting there intact.
    return { ok: false, refusal: 'unavailable' }
  }
  if (read.bytes.byteLength !== input.size) return { ok: false, refusal: 'size_mismatch' }
  const digest = createHash('sha256').update(read.bytes).digest('hex')
  if (digest !== input.sha256.toLowerCase()) return { ok: false, refusal: 'checksum_mismatch' }

  // Fail-closed before writing anything: with no configured algorithm there is nothing to compare
  // the store's answer against, and "we could not tell" is not "encrypted".
  const expected = deps.expectedEncryption()
  if (!expected) return { ok: false, refusal: 'encryption_missing' }
  const verifiedKey = attachmentVerifiedKey(input.siteId, input.attachmentId, digest)
  const written = await deps.write(verifiedKey, read.bytes)
  if (!written.ok) return { ok: false, refusal: 'unavailable' }
  // RustFS is beta, and a bucket recreated mid-life can lose its encryption default: the
  // boot-time check is not a forever guarantee, so the object that will be served is checked here.
  if (written.serverSideEncryption !== expected) return { ok: false, refusal: 'encryption_missing' }

  if (!(await commit(verifiedKey))) return { ok: false, refusal: 'superseded' }

  // Garbage now, not a fault: the verified object is committed. Logged, never thrown, so a store that
  // keeps refusing deletes is visible before it matters for an erasure (which lists the prefix).
  const cleanup = await deps.remove(uploadKey)
  if (!cleanup.ok) log('warn', 'attachment_upload_cleanup_failed', { reason: cleanup.reason })
  return { ok: true, objectKey: verifiedKey }
}
