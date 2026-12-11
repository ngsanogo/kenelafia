import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { Attachment, AttachmentCategory } from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import type { ReadGuard } from '@/auth/readGuard'
import { newUuid } from '@/core/ids'
import { fromB64, openRecord, sealRecord, sha256HexBytes, toB64, type SealedBlob } from '@/core/keyvault'
import type { KeyProvider } from './keyProvider'
import { SealedRecordLockedError } from '@kenelafia/domain/errors'
import { objectStorageConfigured } from '@/sync/attachmentStorage'
import { mergedAliasIds } from './patients'
import {
  opaqueAttachmentFileName,
  safeAttachmentTitle,
  stripImageMetadata,
} from '@kenelafia/domain/attachmentSanitize'

/**
 * Patient-record attachments.
 *
 * Metadata / bytes separation: the audited `Attachment` entity carries the descriptor; bytes live
 * in the `attachmentBlobs` store (outside SyncMeta), also replicated via S3/RustFS when
 * `VITE_OBJECT_STORAGE=true` (`sync/attachmentSync.ts`). Add writes bytes first, then metadata;
 * delete tombstones metadata and purges bytes. Guarded by `clinical:write`.
 */

/** Per-file cap — frugality on low-end Android. */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024

/** Accepted types: common images + PDF. */
export const ACCEPTED_ATTACHMENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const
type AcceptedAttachmentType = (typeof ACCEPTED_ATTACHMENT_TYPES)[number]

function isAcceptedAttachmentType(contentType: string): contentType is AcceptedAttachmentType {
  return (ACCEPTED_ATTACHMENT_TYPES as readonly string[]).includes(contentType)
}

export class UnsupportedAttachmentTypeError extends Error {
  readonly code = 'UNSUPPORTED_ATTACHMENT_TYPE'
  constructor(readonly contentType: string) {
    super(`Unsupported file type: ${contentType || 'unknown'}.`)
    this.name = 'UnsupportedAttachmentTypeError'
  }
}

export class AttachmentTooLargeError extends Error {
  readonly code = 'ATTACHMENT_TOO_LARGE'
  constructor(
    readonly size: number,
    readonly max: number,
  ) {
    super(`File too large (${size} bytes): maximum ${max} bytes.`)
    this.name = 'AttachmentTooLargeError'
  }
}

export class EmptyAttachmentError extends Error {
  readonly code = 'EMPTY_ATTACHMENT'
  constructor() {
    super('Empty file.')
    this.name = 'EmptyAttachmentError'
  }
}

/**
 * Writes the bytes, sealed under `dek` from `repos.attachments.writeSealKey()` — the Attachment
 * entity's own sealing policy, so bytes are never kept in a weaker state than the metadata that
 * describes them (no key → `SealingRequiredError`). The cleartext branch is reached only when that
 * policy explicitly allows it (bench paths, `allowCleartextWrites: true`).
 */
async function storeAttachmentBytes(
  db: KenelafiaDB,
  id: string,
  bytes: ArrayBuffer,
  contentType: string,
  dek: CryptoKey | undefined,
): Promise<void> {
  if (dek) {
    const enc = await sealRecord(dek, 'AttachmentBlob', id, {
      contentType,
      dataB64: toB64(bytes),
    })
    await db.attachmentBlobs.put({ id, enc, contentType })
    return
  }
  await db.attachmentBlobs.put({ id, bytes, contentType })
}

async function loadAttachmentBytes(
  db: KenelafiaDB,
  attachmentId: string,
  keyProvider?: KeyProvider,
): Promise<{ bytes: ArrayBuffer; contentType: string } | undefined> {
  const row = await db.attachmentBlobs.get(attachmentId)
  if (!row) return undefined
  if (row.enc) {
    const dek = keyProvider?.getDek()
    if (!dek) throw new SealedRecordLockedError('Attachment', attachmentId)
    const opened = await openRecord<{ contentType: string; dataB64: string }>(
      dek,
      'AttachmentBlob',
      attachmentId,
      row.enc,
    )
    const view = fromB64(opened.dataB64)
    return {
      bytes: view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer,
      contentType: opened.contentType ?? row.contentType,
    }
  }
  if (row.bytes) return { bytes: row.bytes, contentType: row.contentType }
  return undefined
}

/**
 * The DEK-sealed envelope of an attachment, ready to travel to the object store.
 *
 * Client-side encryption: without it, the object store would receive the decrypted blob, so
 * RustFS, the SSE master key holder and anyone with the S3 credentials could read patient X-rays
 * and ID scans in clear. Uploading this envelope instead means the store only ever holds AES-GCM
 * ciphertext, sealed under a per-site DEK it does not have. `sha256`/`size` are of the ciphertext,
 * which is what the server verifies against; the plaintext fingerprint stays in the metadata.
 */
export async function getAttachmentEnvelope(
  db: KenelafiaDB,
  attachmentId: string,
  keyProvider?: KeyProvider,
): Promise<{ bytes: ArrayBuffer; sha256: string; size: number } | undefined> {
  const row = await db.attachmentBlobs.get(attachmentId)
  if (!row) return undefined
  let enc = row.enc
  if (!enc) {
    // A local blob written without a DEK (degenerate fallback): seal it now so nothing cleartext
    // ever reaches the store; refuse rather than upload plaintext if the key is locked.
    if (!row.bytes) return undefined
    const dek = keyProvider?.getDek()
    if (!dek) throw new SealedRecordLockedError('Attachment', attachmentId)
    enc = await sealRecord(dek, 'AttachmentBlob', attachmentId, {
      contentType: row.contentType,
      dataB64: toB64(row.bytes),
    })
  }
  const encoded = new TextEncoder().encode(JSON.stringify(enc))
  const bytes = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength)
  return { bytes, sha256: await sha256HexBytes(bytes), size: bytes.byteLength }
}

/** Store an encrypted envelope pulled from the object store, verbatim. No DEK needed to store. */
export async function storeAttachmentEnvelope(
  db: KenelafiaDB,
  attachmentId: string,
  envelopeBytes: ArrayBuffer,
  contentType: string,
): Promise<void> {
  let enc: SealedBlob
  try {
    const parsed = JSON.parse(new TextDecoder().decode(envelopeBytes)) as SealedBlob
    if (!parsed || typeof parsed.iv !== 'string' || typeof parsed.ct !== 'string') {
      throw new Error('not a sealed envelope')
    }
    enc = parsed
  } catch {
    throw new Error(`Downloaded attachment ${attachmentId} is not a valid sealed envelope.`)
  }
  await db.attachmentBlobs.put({ id: attachmentId, enc, contentType })
}

export interface AddAttachmentInput {
  patientId: string
  /** Linked encounter (optional). */
  encounterId?: string
  /** Title (default: file name, otherwise "Document"). */
  title?: string
  category?: AttachmentCategory
  contentType: string
  fileName?: string
  /** File bytes. */
  bytes: ArrayBuffer
  note?: string
}

/**
 * Adds an attachment. Validates type and size, computes the SHA-256 fingerprint, writes bytes
 * then metadata. Guarded by `clinical:write`.
 *
 * Fails closed (apps/web/README.md, "Missing key fails closed"): the sealing key is resolved
 * before anything is written, so a locked key refuses the whole write rather than leaving a scan
 * on disk in clear.
 *
 * Bytes and metadata are two IndexedDB writes, not one transaction, because awaiting WebCrypto
 * inside a Dexie transaction commits it early (`PrematureCommitError`). A metadata failure purges
 * the bytes; bytes without metadata are ciphertext no list shows.
 */
export async function addAttachment(
  db: KenelafiaDB,
  repos: Repositories,
  input: AddAttachmentInput,
  ctx: WriteContext,
): Promise<Attachment> {
  assertPermissionForContext(ctx, 'clinical:write')
  const { contentType } = input
  if (!isAcceptedAttachmentType(contentType)) throw new UnsupportedAttachmentTypeError(contentType)
  // Strip image metadata before seal; never persist the OS filename as the stored name.
  const bytes = stripImageMetadata(input.bytes, contentType)
  const size = bytes.byteLength
  if (size === 0) throw new EmptyAttachmentError()
  if (size > MAX_ATTACHMENT_BYTES) throw new AttachmentTooLargeError(size, MAX_ATTACHMENT_BYTES)

  const dek = repos.attachments.writeSealKey()
  const sha256 = await sha256HexBytes(bytes)
  const id = newUuid()
  const opaqueName = opaqueAttachmentFileName(id, contentType)
  await storeAttachmentBytes(db, id, bytes, contentType, dek)
  try {
    return await repos.attachments.create(
      {
        id,
        patientId: input.patientId,
        encounterId: input.encounterId,
        title: safeAttachmentTitle(input.title),
        category: input.category ?? 'other',
        contentType,
        size,
        sha256,
        fileName: opaqueName,
        note: input.note,
        uploadStatus: objectStorageConfigured() ? 'pending-upload' : 'local-only',
      },
      ctx,
    )
  } catch (e) {
    await db.attachmentBlobs.delete(id) // purge the orphan blob if metadata creation failed
    throw e
  }
}

/** Deletes an attachment: metadata tombstone (audit) + byte purge (space). */
export async function deleteAttachment(
  db: KenelafiaDB,
  repos: Repositories,
  attachmentId: string,
  reason: string,
  ctx: WriteContext,
): Promise<void> {
  assertPermissionForContext(ctx, 'clinical:write')
  await repos.attachments.softDelete(attachmentId, reason, ctx)
  await db.attachmentBlobs.delete(attachmentId)
}

/**
 * Builds a `Blob` ready for preview/download from stored bytes.
 *
 * `readGuard` is required, not optional: an optional parameter would let a call site forget it and
 * read the imaging bytes with no authorization at all. Requiring it makes every reader state its
 * authorization; a suite on a bare Dexie passes an `open`-scoped guard rather than omitting the
 * argument.
 */
export async function getAttachmentBlob(
  db: KenelafiaDB,
  attachmentId: string,
  keyProvider: KeyProvider,
  readGuard: ReadGuard,
): Promise<Blob | undefined> {
  readGuard.assert('clinical:read')
  const loaded = await loadAttachmentBytes(db, attachmentId, keyProvider)
  if (!loaded) return undefined
  return new Blob([loaded.bytes], { type: loaded.contentType })
}

function byNewest(a: Attachment, b: Attachment): number {
  return a.updatedAtHlc < b.updatedAtHlc ? 1 : a.updatedAtHlc > b.updatedAtHlc ? -1 : 0
}

/** Attachments for a patient (merged aliases included), newest first. */
export async function listPatientAttachments(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  readGuard: ReadGuard,
): Promise<Attachment[]> {
  readGuard.assert('clinical:read')
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.attachments.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  return (await hydrateAttachments(repos, rows)).sort(byNewest)
}

/** Attachments linked to an encounter, newest first. */
export async function listEncounterAttachments(
  db: KenelafiaDB,
  repos: Repositories,
  encounterId: string,
  readGuard: ReadGuard,
): Promise<Attachment[]> {
  readGuard.assert('clinical:read')
  const rows = await db.attachments.where('[del+encounterId]').equals([0, encounterId]).toArray()
  return (await hydrateAttachments(repos, rows)).sort(byNewest)
}

/** Categories used for imaging exam images (palier 1 — not DICOM). */
const IMAGING_ATTACHMENT_CATEGORIES: readonly AttachmentCategory[] = ['imaging', 'clinical-photo']

export interface ImagingOrderAttachmentScope {
  patientId: string
  encounterId?: string
}

/**
 * Attachments shown while reporting an imaging exam: encounter-scoped when the order carries an
 * `encounterId`, otherwise only imaging / clinical-photo files for the patient (not every document).
 */
export async function listImagingOrderAttachments(
  db: KenelafiaDB,
  repos: Repositories,
  scope: ImagingOrderAttachmentScope,
  readGuard: ReadGuard,
): Promise<Attachment[]> {
  if (scope.encounterId) {
    return listEncounterAttachments(db, repos, scope.encounterId, readGuard)
  }
  const patientRows = await listPatientAttachments(db, repos, scope.patientId, readGuard)
  return patientRows.filter((a) => IMAGING_ATTACHMENT_CATEGORIES.includes(a.category))
}

/**
 * Re-opens attachments selected on a cleartext index through the repository.
 *
 * `patientId`, `encounterId`, `category`, `sha256`, `objectKey`, and `uploadStatus` stay cleartext —
 * hence the indexes — but the file NAME and MIME type are sealed. A read straight off Dexie would
 * render nameless documents, so the panel would show empty rows. Sorting uses `createdAt` (scaffold,
 * cleartext).
 */
async function hydrateAttachments(
  repos: Repositories,
  rows: readonly Attachment[],
): Promise<Attachment[]> {
  return repos.attachments.hydrateRows(rows)
}
