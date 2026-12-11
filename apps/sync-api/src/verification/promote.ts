/**
 * Promote a verification-desk upload to a digest-named verified key.
 * Same shape as attachment promotion, without the patient-envelope assumption.
 */
import { createHash } from 'node:crypto'
import { verificationDocumentUploadKey, verificationDocumentVerifiedKey } from '@kenelafia/api-contract'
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

export type VerificationPromotionRefusal =
  | 'object_not_found'
  | 'size_mismatch'
  | 'checksum_mismatch'
  | 'encryption_missing'
  | 'unavailable'
  | 'superseded'

export type VerificationPromotionOutcome =
  { ok: true; objectKey: string } | { ok: false; refusal: VerificationPromotionRefusal }

interface Deps {
  read: (objectKey: string, maxBytes: number) => Promise<S3ReadOutcome>
  write: (objectKey: string, bytes: Uint8Array) => Promise<S3WriteOutcome>
  remove: (objectKey: string) => Promise<S3DeleteOutcome>
  expectedEncryption: () => string | null
}

const REAL_DEPS: Deps = {
  read: (objectKey, maxBytes) => readAttachmentObject(objectKey, maxBytes),
  write: (objectKey, bytes) => writeAttachmentObject(objectKey, bytes),
  remove: (objectKey) => deleteAttachmentObject(objectKey),
  expectedEncryption: () => getS3Config()?.sseAlgorithm ?? null,
}

export async function promoteVerificationDocumentUpload(
  input: { siteId: string; documentId: string; sha256: string; size: number },
  commit: (verifiedKey: string) => Promise<boolean>,
  deps: Deps = REAL_DEPS,
): Promise<VerificationPromotionOutcome> {
  const uploadKey = verificationDocumentUploadKey(input.siteId, input.documentId)
  const read = await deps.read(uploadKey, input.size)
  if (!read.ok) {
    if (read.reason === 'not_found') return { ok: false, refusal: 'object_not_found' }
    if (read.reason === 'too_large') return { ok: false, refusal: 'size_mismatch' }
    return { ok: false, refusal: 'unavailable' }
  }
  if (read.bytes.byteLength !== input.size) return { ok: false, refusal: 'size_mismatch' }
  const digest = createHash('sha256').update(read.bytes).digest('hex')
  if (digest !== input.sha256.toLowerCase()) return { ok: false, refusal: 'checksum_mismatch' }

  const expected = deps.expectedEncryption()
  if (!expected) return { ok: false, refusal: 'encryption_missing' }
  const verifiedKey = verificationDocumentVerifiedKey(input.siteId, input.documentId, digest)
  const written = await deps.write(verifiedKey, read.bytes)
  if (!written.ok) return { ok: false, refusal: 'unavailable' }
  if (written.serverSideEncryption !== expected) return { ok: false, refusal: 'encryption_missing' }

  if (!(await commit(verifiedKey))) return { ok: false, refusal: 'superseded' }

  const cleanup = await deps.remove(uploadKey)
  if (!cleanup.ok) log('warn', 'verification_upload_cleanup_failed', { reason: cleanup.reason })
  return { ok: true, objectKey: verifiedKey }
}
