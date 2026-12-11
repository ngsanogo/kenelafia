import {
  DeleteObjectCommand,
  GetBucketEncryptionCommand,
  GetObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
  ListObjectsV2Command,
  PutBucketEncryptionCommand,
  PutObjectCommand,
  S3Client,
  type ServerSideEncryption,
  type S3ClientConfig,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import {
  attachmentUploadKey,
  verificationDocumentUploadKey,
  type ComponentState,
} from '@kenelafia/api-contract'
import { objectStorageEnabled, resolveS3Config, type S3Config } from './config.js'
import { mapWithConcurrency } from '../db/concurrency.js'
import { log } from '../runtime/observability.js'
import {
  S3_COMMAND_TIMEOUT_MS,
  S3_CONNECT_TIMEOUT_MS,
  S3_HEALTH_TIMEOUT_MS,
  S3_SOCKET_TIMEOUT_MS,
} from '../runtime/timeouts.js'

let cachedClient: S3Client | null = null
let cachedPresignClient: S3Client | null = null
let cachedConfig: S3Config | null = null

export function getS3Config(): S3Config | null {
  if (cachedConfig) return cachedConfig
  cachedConfig = resolveS3Config()
  return cachedConfig
}

function makeClient(cfg: S3Config, endpoint: string): S3Client {
  const clientConfig: S3ClientConfig = {
    region: cfg.region,
    endpoint,
    credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
    forcePathStyle: cfg.forcePathStyle,
    // Per-attempt socket bounds; wall-clock cap is `withS3Deadline`, not retries × these.
    requestHandler: {
      connectionTimeout: S3_CONNECT_TIMEOUT_MS,
      requestTimeout: S3_SOCKET_TIMEOUT_MS,
    },
  }
  return new S3Client(clientConfig)
}

/**
 * Typed delete failure for ops logs. `ok: false` never means bytes are gone; do not log object keys.
 */
export type S3FailureReason =
  /** No answer within wall-clock budget. */
  | 'timeout'
  /** The store answered, and said no: bad credentials, bucket policy, expired signature. */
  | 'forbidden'
  /** The store answered, and the object (or bucket) is not there. */
  | 'not_found'
  /** Anything else that reached us as an exception: DNS, connection refused, TLS, 5xx. */
  | 'network'
  /** No store configured, or the boot latch fired. Nothing was attempted. */
  | 'disabled'

/** Outcome of a mutating object-store call. `ok: false` NEVER means "the bytes are gone". */
export type S3DeleteOutcome = { ok: true } | { ok: false; reason: S3FailureReason }

/**
 * Outcome of reading an object back into memory. `too_large` is its own reason, not a store fault:
 * the store answered, and the object is bigger than the caller is prepared to hold.
 */
export type S3ReadOutcome =
  { ok: true; bytes: Buffer } | { ok: false; reason: S3FailureReason | 'too_large' }

/** Outcome of a server-side write. The applied encryption is read off the store's own answer. */
export type S3WriteOutcome =
  { ok: true; serverSideEncryption: string | undefined } | { ok: false; reason: S3FailureReason }

/** Outcome of erasing everything under a prefix. `deleted` counts objects the store confirmed gone. */
export type S3PrefixDeleteOutcome =
  { ok: true; deleted: number } | { ok: false; reason: S3FailureReason; deleted: number; failed: number }

/** Raised by `withS3Deadline` when the budget expires. Distinguishable by name, not by message. */
export class S3TimeoutError extends Error {
  override readonly name = 'S3TimeoutError'
  constructor(budgetMs: number) {
    super(`Object store did not answer within ${budgetMs} ms`)
  }
}

/** Map store errors to `S3FailureReason`; unrecognised → `network`, never success. */
export function classifyS3Error(err: unknown): S3FailureReason {
  if (err instanceof S3TimeoutError) return 'timeout'
  const name = err instanceof Error ? err.name : ''
  // The SDK surfaces its own socket/connect timeouts under these names, and an aborted request
  // (ours or the handler's) as `AbortError`.
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'RequestAbortedException') {
    return 'timeout'
  }
  const status = (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode
  if (status === 401 || status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  // Some stores raise the modelled exception without a status (RustFS does, on HeadObject).
  if (name === 'NotFound' || name === 'NoSuchKey' || name === 'NoSuchBucket') return 'not_found'
  if (name === 'AccessDenied' || name === 'InvalidAccessKeyId' || name === 'SignatureDoesNotMatch') {
    return 'forbidden'
  }
  return 'network'
}

/**
 * Wall-clock bound on one store call (retries included). Races a timer against the work; abort is
 * cooperative. Swallows the losing promise so slow stores cannot crash the process.
 */
export async function withS3Deadline<T>(
  budgetMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const running = run(controller.signal)
  running.catch(() => {})
  try {
    return await Promise.race([
      running,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new S3TimeoutError(budgetMs))
        }, budgetMs)
        // Do not block graceful shutdown on a pending deadline.
        timer.unref()
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Client for server-side calls (head, bucket bootstrap) — stays on the internal network. */
export function getS3Client(): S3Client | null {
  const cfg = getS3Config()
  if (!cfg) return null
  cachedClient ??= makeClient(cfg, cfg.endpoint)
  return cachedClient
}

/**
 * Client used ONLY to sign presigned URLs, bound to the browser-facing endpoint.
 * See `S3Config.publicEndpoint`: SigV4 signs the Host, so the URL must be signed for the host the
 * browser will actually request, not the one the server talks to.
 */
function getS3PresignClient(): S3Client | null {
  const cfg = getS3Config()
  if (!cfg) return null
  cachedPresignClient ??= makeClient(cfg, cfg.publicEndpoint)
  return cachedPresignClient
}

/** Test hook — reset cached clients/config. */
export function resetS3ClientForTests(): void {
  cachedClient = null
  cachedPresignClient = null
  cachedConfig = null
}

/**
 * Presign a PUT to the attachment's UPLOAD key — the only key a workstation can ever write. Nothing is
 * served from it: `complete` reads it back, verifies it, and writes the verified key itself.
 */
export async function presignAttachmentUpload(
  siteId: string,
  attachmentId: string,
  contentType: string,
  size: number,
): Promise<{ uploadUrl: string; objectKey: string; expiresAt: string } | null> {
  const cfg = getS3Config()
  const client = getS3PresignClient()
  if (!cfg || !client) return null
  const objectKey = attachmentUploadKey(siteId, attachmentId)
  // No SSE on presign: browser cannot echo signed headers; bucket default applies encryption.
  const command = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: objectKey,
    ContentType: contentType,
    ContentLength: size,
  })
  const uploadUrl = await getSignedUrl(client, command, { expiresIn: cfg.presignTtlSeconds })
  const expiresAt = new Date(Date.now() + cfg.presignTtlSeconds * 1000).toISOString()
  return { uploadUrl, objectKey, expiresAt }
}

/** Presign verification-document upload (upload key only; server promotes to digest key). */
export async function presignVerificationDocumentUpload(
  siteId: string,
  documentId: string,
  contentType: string,
  size: number,
): Promise<{ uploadUrl: string; objectKey: string; expiresAt: string } | null> {
  const cfg = getS3Config()
  const client = getS3PresignClient()
  if (!cfg || !client) return null
  const objectKey = verificationDocumentUploadKey(siteId, documentId)
  const command = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: objectKey,
    ContentType: contentType,
    ContentLength: size,
  })
  const uploadUrl = await getSignedUrl(client, command, { expiresIn: cfg.presignTtlSeconds })
  const expiresAt = new Date(Date.now() + cfg.presignTtlSeconds * 1000).toISOString()
  return { uploadUrl, objectKey, expiresAt }
}

/**
 * Presign a GET for a VERIFIED object. The key comes from the `attachment_objects` row the caller
 * just read as `ready` — never recomputed from the attachment id, which would name the upload key.
 */
export async function presignAttachmentDownload(
  objectKey: string,
): Promise<{ downloadUrl: string; objectKey: string; expiresAt: string } | null> {
  const cfg = getS3Config()
  const client = getS3PresignClient()
  if (!cfg || !client) return null
  // Force download as octet-stream + attachment to avoid XSS from stored Content-Type.
  const getCmd = new GetObjectCommand({
    Bucket: cfg.bucket,
    Key: objectKey,
    ResponseContentType: 'application/octet-stream',
    ResponseContentDisposition: 'attachment',
  })
  const downloadUrl = await getSignedUrl(client, getCmd, { expiresIn: cfg.presignTtlSeconds })
  const expiresAt = new Date(Date.now() + cfg.presignTtlSeconds * 1000).toISOString()
  return { downloadUrl, objectKey, expiresAt }
}

/**
 * Delete one object; idempotent S3 success on missing keys. Typed outcome (RGPD Art. 17 purge):
 * only explicit success means bytes are gone — not inferred from 404.
 */
export async function deleteAttachmentObject(objectKey: string): Promise<S3DeleteOutcome> {
  const cfg = getS3Config()
  const client = getS3Client()
  if (!cfg || !client) return { ok: false, reason: 'disabled' }
  try {
    await withS3Deadline(S3_COMMAND_TIMEOUT_MS, (abortSignal) =>
      client.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: objectKey }), { abortSignal }),
    )
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: classifyS3Error(err) }
  }
}

/**
 * Read object into memory up to `maxBytes`. Single GET (no HEAD+GET race); bound on Content-Length
 * and streamed total.
 */
export async function readAttachmentObject(objectKey: string, maxBytes: number): Promise<S3ReadOutcome> {
  const cfg = getS3Config()
  const client = getS3Client()
  if (!cfg || !client) return { ok: false, reason: 'disabled' }
  try {
    return await withS3Deadline(S3_COMMAND_TIMEOUT_MS, async (abortSignal): Promise<S3ReadOutcome> => {
      const res = await client.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: objectKey }), {
        abortSignal,
      })
      const body = res.Body as (AsyncIterable<Uint8Array> & { destroy?: () => void }) | undefined
      if (!body || typeof body[Symbol.asyncIterator] !== 'function') throw new Error('s3_empty_body')
      if (res.ContentLength != null && res.ContentLength > maxBytes) {
        body.destroy?.()
        return { ok: false, reason: 'too_large' }
      }
      const chunks: Uint8Array[] = []
      let total = 0
      for await (const chunk of body) {
        if (abortSignal.aborted) throw new S3TimeoutError(S3_COMMAND_TIMEOUT_MS)
        total += chunk.byteLength
        if (total > maxBytes) return { ok: false, reason: 'too_large' }
        chunks.push(chunk)
      }
      return { ok: true, bytes: Buffer.concat(chunks, total) }
    })
  } catch (err) {
    const reason = classifyS3Error(err)
    log('warn', 's3_read_failed', { reason })
    return { ok: false, reason }
  }
}

/** Server write; encryption taken from the PutObject response, not bucket HEAD. */
export async function writeAttachmentObject(
  objectKey: string,
  bytes: Uint8Array,
): Promise<S3WriteOutcome> {
  const cfg = getS3Config()
  const client = getS3Client()
  if (!cfg || !client) return { ok: false, reason: 'disabled' }
  try {
    const res = await withS3Deadline(S3_COMMAND_TIMEOUT_MS, (abortSignal) =>
      client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: objectKey,
          Body: bytes,
          ContentType: 'application/octet-stream',
          ContentLength: bytes.byteLength,
        }),
        { abortSignal },
      ),
    )
    return { ok: true, serverSideEncryption: res.ServerSideEncryption }
  } catch (err) {
    const reason = classifyS3Error(err)
    log('warn', 's3_write_failed', { reason })
    return { ok: false, reason }
  }
}

/** How many deletes run at once under one prefix. A constant, like the purge's own bound. */
const PREFIX_DELETE_CONCURRENCY = 8

/** Whitelist erasure prefixes; bad args throw instead of listing the bucket root. */
const ERASABLE_PREFIX = /^[^/]+\/(?:attachments|verification)\/(?:[0-9a-f-]{36})?$/i

/** List prefix then delete all keys (upload, verified, orphans); listing failure ⇒ incomplete. */
export async function deleteAttachmentObjectsUnder(prefix: string): Promise<S3PrefixDeleteOutcome> {
  if (!ERASABLE_PREFIX.test(prefix)) {
    throw new Error(
      'deleteAttachmentObjectsUnder: refusing a prefix outside <site>/{attachments,verification}/',
    )
  }
  const cfg = getS3Config()
  const client = getS3Client()
  if (!cfg || !client) return { ok: false, reason: 'disabled', deleted: 0, failed: 0 }
  let deleted = 0
  let failed = 0
  let firstFailure: S3FailureReason | null = null
  let continuationToken: string | undefined
  do {
    let keys: string[]
    try {
      const page = await withS3Deadline(S3_COMMAND_TIMEOUT_MS, (abortSignal) =>
        client.send(
          new ListObjectsV2Command({
            Bucket: cfg.bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken,
          }),
          { abortSignal },
        ),
      )
      keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [o.Key] : []))
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
    } catch (err) {
      // Listing failed: caller keeps rows and may retry.
      return { ok: false, reason: classifyS3Error(err), deleted, failed: failed + 1 }
    }
    const outcomes = await mapWithConcurrency(keys, PREFIX_DELETE_CONCURRENCY, deleteAttachmentObject)
    for (const outcome of outcomes) {
      if (outcome.ok) deleted++
      else {
        failed++
        firstFailure ??= outcome.reason
      }
    }
  } while (continuationToken)
  return firstFailure ? { ok: false, reason: firstFailure, deleted, failed } : { ok: true, deleted }
}

interface S3ListedObject {
  key: string
  sizeBytes: number
}

export type S3ListOutcome =
  { ok: true; objects: S3ListedObject[] } | { ok: false; reason: S3FailureReason }

/**
 * List every object under an attachment or verification prefix (client export, purge proof). The
 * same prefix whitelist as {@link deleteAttachmentObjectsUnder}, so a listing can never be pointed
 * at another site's tree by a malformed id. A listing that fails is `ok: false`, never "empty".
 */
export async function listAttachmentObjectsUnder(prefix: string): Promise<S3ListOutcome> {
  if (!ERASABLE_PREFIX.test(prefix)) {
    throw new Error(
      'listAttachmentObjectsUnder: refusing a prefix outside <site>/{attachments,verification}/',
    )
  }
  const cfg = getS3Config()
  const client = getS3Client()
  if (!cfg || !client) return { ok: false, reason: 'disabled' }
  const objects: S3ListedObject[] = []
  let continuationToken: string | undefined
  try {
    do {
      const page = await withS3Deadline(S3_COMMAND_TIMEOUT_MS, (abortSignal) =>
        client.send(
          new ListObjectsV2Command({
            Bucket: cfg.bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken,
          }),
          { abortSignal },
        ),
      )
      for (const o of page.Contents ?? []) {
        if (o.Key) objects.push({ key: o.Key, sizeBytes: o.Size ?? 0 })
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (continuationToken)
  } catch (err) {
    return { ok: false, reason: classifyS3Error(err) }
  }
  return { ok: true, objects }
}

/**
 * Bucket default SSE (browser presign cannot carry SSE headers). Verify encryption after apply;
 * throws on failure — clear-text patient objects are not a degrade mode.
 */
export async function ensureBucketReady(): Promise<void> {
  const cfg = getS3Config()
  const client = getS3Client()
  if (!cfg || !client) return
  // Boot calls bounded so a hung store cannot block listen forever.
  try {
    await withS3Deadline(S3_COMMAND_TIMEOUT_MS, (abortSignal) =>
      client.send(new HeadBucketCommand({ Bucket: cfg.bucket }), { abortSignal }),
    )
  } catch {
    await withS3Deadline(S3_COMMAND_TIMEOUT_MS, (abortSignal) =>
      client.send(new CreateBucketCommand({ Bucket: cfg.bucket }), { abortSignal }),
    )
  }

  await withS3Deadline(S3_COMMAND_TIMEOUT_MS, (abortSignal) =>
    client.send(
      new PutBucketEncryptionCommand({
        Bucket: cfg.bucket,
        ServerSideEncryptionConfiguration: {
          Rules: [
            {
              ApplyServerSideEncryptionByDefault: {
                SSEAlgorithm: cfg.sseAlgorithm as ServerSideEncryption,
              },
            },
          ],
        },
      }),
      { abortSignal },
    ),
  )

  // Read-back proves the store did not ignore PutBucketEncryption.
  const applied = await withS3Deadline(S3_COMMAND_TIMEOUT_MS, (abortSignal) =>
    client.send(new GetBucketEncryptionCommand({ Bucket: cfg.bucket }), { abortSignal }),
  )
  const algorithm =
    applied.ServerSideEncryptionConfiguration?.Rules?.[0]?.ApplyServerSideEncryptionByDefault
      ?.SSEAlgorithm
  if (algorithm !== cfg.sseAlgorithm) {
    throw new Error(
      `Object storage refused at-rest encryption: expected ${cfg.sseAlgorithm}, got ${algorithm ?? 'none'}.`,
    )
  }
  log('info', 's3_bucket_ready', { bucket: cfg.bucket, encryption: algorithm })
}

/**
 * Health probe: `disabled` | `down` | `up`. Never throws.
 */
export async function checkStorage(): Promise<ComponentState> {
  const cfg = getS3Config()
  if (!cfg) return 'disabled'
  // Latched at boot: report down even if HEAD would succeed now.
  if (!objectStorageEnabled()) return 'down'
  const client = getS3Client()
  if (!client) return 'down'
  try {
    // Shorter than command timeout so a dead store does not fail the whole healthcheck.
    await withS3Deadline(S3_HEALTH_TIMEOUT_MS, (abortSignal) =>
      client.send(new HeadBucketCommand({ Bucket: cfg.bucket }), { abortSignal }),
    )
    return 'up'
  } catch (err) {
    log('warn', 's3_probe_down', { reason: classifyS3Error(err) })
    return 'down'
  }
}
