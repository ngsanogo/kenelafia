/**
 * Attachment binary sync — presigned S3 upload/download (v2).
 * Metadata flows via normal JSON push/pull once uploadStatus === 'synced'.
 */

import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import type { Attachment, AttachmentUploadStatus } from '@kenelafia/domain/entities'
import {
  type AttachmentCompleteResponse,
  type AttachmentDownloadUrlResponse,
  type AttachmentUploadUrlResponse,
  isRole,
} from '@kenelafia/api-contract'
import { getAttachmentEnvelope, storeAttachmentEnvelope } from '@/repo/attachments'
import type { KeyProvider } from '@/repo/keyProvider'
import type { ReadGuard, ReadScope } from '@/auth/readGuard'
import {
  createSyncFetch,
  readProblem,
  SyncHttpError,
  SyncTimeoutError,
  type SyncClientOptions,
} from './config'
import { objectStorageConfigured } from './attachmentStorage'
import { ATTACHMENT_BLOB_TIMEOUT_MS } from './constants'
import { logFailure } from '@/telemetry/consoleSafe'

export interface AttachmentSyncOptions extends SyncClientOptions {
  keyProvider?: KeyProvider
  /** Wired in the app so this stage can read `attachments`/`users` whoever is signed in. */
  readGuard?: ReadGuard
  /**
   * Budget for a BLOB transfer, distinct from `timeoutMs` (which covers the JSON API calls):
   * megabytes over a district link legitimately need minutes. Overridable so tests can prove the
   * bound exists without waiting for it.
   */
  blobTimeoutMs?: number
}

export interface AttachmentSyncReport {
  uploadsAttempted: number
  uploadsCompleted: number
  downloadsAttempted: number
  downloadsCompleted: number
  /** The documents that did not transfer, each counted once: the person reads this number. */
  errors: number
}

/**
 * One pass, with the ids behind `errors`. A cycle runs two passes (before the push, after the pull)
 * and a document that fails in both is still one document.
 */
export interface AttachmentPassReport extends AttachmentSyncReport {
  failed: readonly string[]
}

function isReadyForMetadataPush(status: AttachmentUploadStatus | undefined): boolean {
  if (status === 'local-only') return false
  return status === 'synced' || status === undefined
}

/**
 * Elevation this module runs under (see `ReadGuard.runAsSystem`).
 *
 * Attachment sync is the only sync stage that reads permission-bearing tables: `attachments`
 * (clinical:read) to know what to upload, and `users` (admin:users) to attribute the write. It must
 * work whoever is signed in, so a cashier leaving the tab open doesn't stall another user's upload.
 * Every other sync stage touches only unguarded bookkeeping tables and needs no permissions.
 */
const ATTACHMENT_SYNC_SCOPE = {
  kind: 'system',
  reason: 'attachment sync: upload/download scans on the application’s behalf',
  permits: ['clinical:read', 'admin:users'],
} as const satisfies Extract<ReadScope, { kind: 'system' }>

/**
 * Timed fetch for the two blob transfers, which go to a presigned object-store URL rather than to
 * the sync API. `token: null` and `personSession: null` keep both credentials off a URL that is
 * already signed and lives on another origin. The point of going through `createSyncFetch` at all
 * is its AbortController.
 */
function createBlobFetch(opts: AttachmentSyncOptions, siteId: string) {
  return createSyncFetch({
    ...opts,
    siteId,
    token: null,
    personSession: null,
    timeoutMs: opts.blobTimeoutMs ?? ATTACHMENT_BLOB_TIMEOUT_MS,
  })
}

/** Runs `fn` elevated when a guard is wired; plain otherwise (tests build no guard). */
function asAttachmentSync<T>(guard: ReadGuard | undefined, fn: () => Promise<T>): Promise<T> {
  return guard ? guard.runAsSystem(ATTACHMENT_SYNC_SCOPE, fn) : fn()
}

/** Skip Attachment changelog rows until binary upload completed (or tombstone delete). */
export async function shouldPushAttachmentChange(
  db: KenelafiaDB,
  entityId: string,
  op: string,
  readGuard?: ReadGuard,
): Promise<boolean> {
  if (op === 'delete') return true
  const row = await asAttachmentSync(readGuard, () => db.attachments.get(entityId))
  if (!row) return false
  return isReadyForMetadataPush(row.uploadStatus)
}

/** The attachment's author is not an account this workstation knows, under a role it resolves. */
class AttachmentAuthorUnknownError extends Error {
  readonly code = 'ATTACHMENT_AUTHOR_UNKNOWN'
  constructor() {
    super('The attachment author has no resolvable role on this workstation.')
    this.name = 'AttachmentAuthorUnknownError'
  }
}

/**
 * The transfer-state writes are made in the name of the attachment's author, under the author's
 * own role — so the repository's write check (`clinical:write` on an Attachment) is the author's.
 *
 * Fail closed: an author this workstation does not know, or whose stored role does not resolve,
 * gets no context at all. Falling back to the broadest role would let exactly the one case nobody
 * can vouch for pass every check.
 */
async function writeContextForAttachment(
  db: KenelafiaDB,
  attachment: Attachment,
  deviceId: string,
): Promise<WriteContext> {
  const user = await db.users.get(attachment.createdBy)
  if (!user || !isRole(user.role)) throw new AttachmentAuthorUnknownError()
  return {
    siteId: attachment.siteId,
    deviceId,
    userId: attachment.createdBy,
    role: user.role,
  }
}

/**
 * One attachment's transfer, isolated: a row whose bookkeeping write is refused counts as an
 * error for this cycle (the outcome stays `partial_failure`) and the next row still runs.
 */
async function transferIsolated(run: () => Promise<TransferOutcome>): Promise<TransferOutcome> {
  try {
    return await run()
  } catch (err) {
    logFailure('attachmentSync.transfer', err)
    return false
  }
}

/**
 * A failure that is not the document's own: no answer (the network, a timeout), a 5xx from the sync
 * API or the object store, or a 429. Every other document of the pass would meet it too. A 4xx about
 * this document, or a local write that failed, is the document's own.
 */
function unreachable(err: unknown): boolean {
  if (err instanceof SyncHttpError) return err.status === 429 || err.status >= 500
  return (
    err instanceof SyncTimeoutError ||
    err instanceof TypeError ||
    (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError'))
  )
}

async function patchAttachmentStatus(
  db: KenelafiaDB,
  repos: Repositories,
  attachment: Attachment,
  deviceId: string,
  patch: Partial<Pick<Attachment, 'uploadStatus' | 'objectKey'>>,
): Promise<void> {
  const ctx = await writeContextForAttachment(db, attachment, deviceId)
  await repos.attachments.update(attachment.id, patch, ctx)
}

/**
 * `deleted`: the server answered `410 attachment.deleted` — the attachment was deleted or erased on
 * another workstation. Terminal, and not a sync failure: this workstation stops trying to send
 * bytes the deletion removed, and the tombstone (pull) or the erasure feed removes its local copy.
 *
 * `unreachable`: the transfer failed for a reason that is not this document's (`unreachable()`).
 * The pass stops there and the next cycle tries again.
 */
type TransferOutcome = boolean | 'deleted' | 'unreachable'

/**
 * Parks a row the server refused as deleted: `local-only` is the one state that neither uploads nor
 * pushes metadata nor counts as an error, so nothing is retried while the deletion travels here.
 */
async function parkDeleted(
  db: KenelafiaDB,
  repos: Repositories,
  attachment: Attachment,
  deviceId: string,
): Promise<'deleted'> {
  await patchAttachmentStatus(db, repos, attachment, deviceId, { uploadStatus: 'local-only' })
  return 'deleted'
}

async function uploadOne(
  db: KenelafiaDB,
  repos: Repositories,
  attachment: Attachment,
  siteId: string,
  deviceId: string,
  opts: AttachmentSyncOptions,
): Promise<TransferOutcome> {
  // Upload the DEK-sealed envelope, never the decrypted blob — the object store must only ever
  // hold ciphertext. `contentType` on the wire is octet-stream (the object is opaque), which also
  // removes the stored-XSS-by-content-type vector; the real MIME lives inside the envelope and
  // in the sealed metadata. The sha256/size the server verifies are of the ciphertext.
  const envelope = await getAttachmentEnvelope(db, attachment.id, opts.keyProvider)
  if (!envelope) {
    await patchAttachmentStatus(db, repos, attachment, deviceId, { uploadStatus: 'error' })
    return false
  }

  await patchAttachmentStatus(db, repos, attachment, deviceId, { uploadStatus: 'uploading' })

  const syncFetch = createSyncFetch({ ...opts, siteId })
  const body = {
    sha256: envelope.sha256,
    size: envelope.size,
    contentType: 'application/octet-stream',
  }

  // `null` = the server already holds verified bytes for this attachment: skip straight to `complete`.
  let uploadMeta: AttachmentUploadUrlResponse | null
  try {
    const res = await syncFetch(`/api/v1/sync/attachments/${attachment.id}/upload-url`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    const refusal = res.ok ? undefined : (await readProblem(res.clone())).code
    if (refusal === 'attachment.deleted') return await parkDeleted(db, repos, attachment, deviceId)
    if (res.status === 409 && refusal === 'attachment.already_ready') {
      // A previous cycle's `complete` succeeded on the server but its answer never arrived (timeout,
      // power cut). A verified attachment cannot be re-uploaded, so re-sending the bytes is
      // refused; `complete` is idempotent and hands back the verified key. Without this branch the row
      // would retry the refused upload forever and never reach `synced`.
      uploadMeta = null
    } else {
      if (!res.ok) throw new SyncHttpError(res.status, 'upload_url_failed')
      uploadMeta = (await res.json()) as AttachmentUploadUrlResponse
    }
  } catch (err) {
    await patchAttachmentStatus(db, repos, attachment, deviceId, { uploadStatus: 'pending-upload' })
    return unreachable(err) ? 'unreachable' : false
  }

  if (uploadMeta) {
    try {
      // Presigned object-store URL, NOT the sync API: no credential goes to a URL that already
      // carries its own SigV4 signature (see createBlobFetch). What we want from createSyncFetch is
      // its AbortController — a raw `fetch` here has no timeout and can hang forever on a half-open
      // link.
      const blobFetch = createBlobFetch(opts, siteId)
      const put = await blobFetch(uploadMeta.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: envelope.bytes,
      })
      if (!put.ok) throw new SyncHttpError(put.status, 'put_failed')
    } catch (err) {
      await patchAttachmentStatus(db, repos, attachment, deviceId, { uploadStatus: 'pending-upload' })
      return unreachable(err) ? 'unreachable' : false
    }
  }

  try {
    const res = await syncFetch(`/api/v1/sync/attachments/${attachment.id}/complete`, {
      method: 'POST',
      body: JSON.stringify({ sha256: envelope.sha256 }),
    })
    if (!res.ok && (await readProblem(res.clone())).code === 'attachment.deleted') {
      return await parkDeleted(db, repos, attachment, deviceId)
    }
    if (!res.ok) throw new SyncHttpError(res.status, 'complete_failed')
    const complete = (await res.json()) as AttachmentCompleteResponse
    await patchAttachmentStatus(db, repos, attachment, deviceId, {
      objectKey: complete.objectKey,
      uploadStatus: 'synced',
    })
    return true
  } catch (err) {
    await patchAttachmentStatus(db, repos, attachment, deviceId, { uploadStatus: 'pending-upload' })
    return unreachable(err) ? 'unreachable' : false
  }
}

async function downloadOne(
  db: KenelafiaDB,
  repos: Repositories,
  attachment: Attachment,
  siteId: string,
  deviceId: string,
  opts: AttachmentSyncOptions,
): Promise<TransferOutcome> {
  const syncFetch = createSyncFetch({ ...opts, siteId })
  let downloadMeta: AttachmentDownloadUrlResponse
  try {
    const res = await syncFetch(`/api/v1/sync/attachments/${attachment.id}/download-url`)
    if (!res.ok && (await readProblem(res.clone())).code === 'attachment.deleted') {
      return await parkDeleted(db, repos, attachment, deviceId)
    }
    if (!res.ok) throw new SyncHttpError(res.status, 'download_url_failed')
    downloadMeta = (await res.json()) as AttachmentDownloadUrlResponse
  } catch (err) {
    return unreachable(err) ? 'unreachable' : false
  }

  try {
    const blobFetch = createBlobFetch(opts, siteId)
    const res = await blobFetch(downloadMeta.downloadUrl)
    if (!res.ok) throw new SyncHttpError(res.status, 'get_failed')
    const bytes = await res.arrayBuffer()
    // The object is the sealed envelope — store it verbatim (opening happens later under the DEK).
    await storeAttachmentEnvelope(db, attachment.id, bytes, attachment.contentType)
    await patchAttachmentStatus(db, repos, attachment, deviceId, {
      // The key the server is actually serving, not one rebuilt from the id.
      objectKey: downloadMeta.objectKey,
      uploadStatus: 'synced',
    })
    return true
  } catch (err) {
    return unreachable(err) ? 'unreachable' : false
  }
}

/** Upload pending blobs then pull down missing local bytes for synced metadata. */
export async function syncAttachmentBlobs(
  db: KenelafiaDB,
  repos: Repositories,
  siteId: string,
  deviceId: string,
  opts: AttachmentSyncOptions = {},
): Promise<AttachmentPassReport> {
  const report = {
    uploadsAttempted: 0,
    uploadsCompleted: 0,
    downloadsAttempted: 0,
    downloadsCompleted: 0,
  }
  const failed = new Set<string>()
  const done = (): AttachmentPassReport => ({ ...report, errors: failed.size, failed: [...failed] })

  if (!objectStorageConfigured()) return done()

  return asAttachmentSync(opts.readGuard, async () => {
    // A row parked at `error` (local blob gone) matches none of the transfer-state queries below, so
    // it must be counted here, each cycle, or the outcome would read `full_success` while the
    // attachment never reached the server.
    const parked = await db.attachments.where('[del+uploadStatus]').equals([0, 'error']).primaryKeys()
    for (const id of parked) failed.add(id)

    // The `[del+uploadStatus]` compound index fetches exactly the rows in each transfer state. The
    // three states below are all local (uploading or marked for download), so `uploadStatus` is
    // always cleartext and covered by the index.
    const pendingUpload = await db.attachments
      .where('[del+uploadStatus]')
      .anyOf([
        [0, 'pending-upload'],
        [0, 'uploading'],
      ])
      .toArray()
    // Once a transfer fails for a reason that is not its document's, the rest of the pass is
    // counted as not moved without a request: the sync API's per-device budget stays for the
    // records' push, which comes next.
    let stopped = false
    for (const att of pendingUpload) {
      // Only the workstation that wrote an attachment holds its bytes. A peer can pull the row
      // before the author's upload is done and must wait for the author's `synced` to arrive by
      // pull, not try to send bytes it does not have.
      if (att.originDeviceId !== deviceId) continue
      if (stopped) {
        failed.add(att.id)
        continue
      }
      report.uploadsAttempted++
      const outcome = await transferIsolated(() => uploadOne(db, repos, att, siteId, deviceId, opts))
      if (outcome === true) report.uploadsCompleted++
      else if (outcome === false || outcome === 'unreachable') failed.add(att.id)
      if (outcome === 'unreachable') stopped = true
    }

    const pendingDownload = await db.attachments
      .where('[del+uploadStatus]')
      .equals([0, 'pending-download'])
      .toArray()
    for (const att of pendingDownload) {
      const hasBlob = await db.attachmentBlobs.get(att.id)
      if (hasBlob) {
        const marked = await transferIsolated(async () => {
          await patchAttachmentStatus(db, repos, att, deviceId, { uploadStatus: 'synced' })
          return true
        })
        if (marked === false) failed.add(att.id)
        continue
      }
      if (stopped) {
        failed.add(att.id)
        continue
      }
      report.downloadsAttempted++
      const outcome = await transferIsolated(() => downloadOne(db, repos, att, siteId, deviceId, opts))
      if (outcome === true) report.downloadsCompleted++
      else if (outcome === false || outcome === 'unreachable') failed.add(att.id)
      if (outcome === 'unreachable') stopped = true
    }

    return done()
  })
}

/** After metadata pull — mark attachments needing local blob fetch. */
export async function markAttachmentsPendingDownload(
  db: KenelafiaDB,
  readGuard?: ReadGuard,
): Promise<number> {
  return asAttachmentSync(readGuard, async () => {
    let marked = 0
    const rows = await db.attachments.where('del').equals(0).toArray()
    for (const att of rows) {
      if (att.uploadStatus === 'synced' && att.objectKey) {
        const hasBlob = await db.attachmentBlobs.get(att.id)
        if (!hasBlob) {
          await db.attachments.update(att.id, { uploadStatus: 'pending-download' })
          marked++
        }
      } else if (att.objectKey && !att.uploadStatus) {
        const hasBlob = await db.attachmentBlobs.get(att.id)
        if (!hasBlob) {
          await db.attachments.update(att.id, { uploadStatus: 'pending-download' })
          marked++
        }
      }
    }
    return marked
  })
}
