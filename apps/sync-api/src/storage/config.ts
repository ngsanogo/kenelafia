/**
 * S3-compatible storage (RustFS or any S3 API). Full config enables attachments; incomplete +
 * `S3_OPTIONAL=true` disables; otherwise refuse to start.
 */

import { isProductionRuntime } from '../config.js'
import { readSecretEnv } from '../crypto/secretEnv.js'

export interface S3Config {
  /** Server-side endpoint. Reached from inside the Docker network; never leaves the host. */
  endpoint: string
  /**
   * Browser-facing endpoint for presigned URLs. SigV4 signs Host; internal names are not reachable
   * from the browser. Defaults to `endpoint` (native dev).
   */
  publicEndpoint: string
  region: string
  accessKey: string
  secretKey: string
  bucket: string
  forcePathStyle: boolean
  presignTtlSeconds: number
  /** Bucket default SSE; boot verifies the store applied it (patient imaging). */
  sseAlgorithm: string
}

/** Trimmed empty string counts as unset (Compose often passes `''`). */
function envOrDefault(name: string, fallback: string): string {
  const raw = process.env[name]?.trim()
  return raw === undefined || raw === '' ? fallback : raw
}

function s3Optional(): boolean {
  if (process.env.S3_OPTIONAL !== 'true') return false
  // Prod needs `S3_OPTIONAL_FORCE` — attachments are core to the record.
  if (isProductionRuntime() && process.env.S3_OPTIONAL_FORCE !== 'true') {
    throw new Error(
      'S3_OPTIONAL=true is refused in production (attachments are half the patient record). ' +
        'Set S3_OPTIONAL_FORCE=true only for an explicit, temporary degrade.',
    )
  }
  return true
}

export function resolveS3Config(): S3Config | null {
  const endpoint = process.env.S3_ENDPOINT?.trim()
  const bucket = process.env.S3_BUCKET?.trim()
  // Prefer `_FILE` secrets when available.
  const accessKey = readSecretEnv('S3_ACCESS_KEY')
  const secretKey = readSecretEnv('S3_SECRET_KEY')
  if (!endpoint || !bucket || !accessKey || !secretKey) {
    if (s3Optional()) return null
    throw new Error(
      'S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY and S3_SECRET_KEY must all be set. ' +
        'To run the API without attachments on purpose, set S3_OPTIONAL=true.',
    )
  }
  const forceRaw = process.env.S3_FORCE_PATH_STYLE?.trim()
  if (forceRaw !== 'true' && forceRaw !== 'false') {
    throw new Error('S3_FORCE_PATH_STYLE must be set explicitly to true or false.')
  }
  const ttlRaw = process.env.S3_PRESIGN_TTL_SECONDS?.trim()
  let ttlParsed: number
  if (!ttlRaw) {
    ttlParsed = 900
  } else {
    ttlParsed = Number(ttlRaw)
    if (!Number.isFinite(ttlParsed) || ttlParsed < 60 || ttlParsed > 900) {
      throw new Error('S3_PRESIGN_TTL_SECONDS must be between 60 and 900 (inclusive) when set.')
    }
  }
  return {
    endpoint,
    publicEndpoint: envOrDefault('S3_PUBLIC_ENDPOINT', endpoint),
    region: envOrDefault('S3_REGION', 'us-east-1'),
    accessKey,
    secretKey,
    bucket,
    forcePathStyle: forceRaw === 'true',
    presignTtlSeconds: ttlParsed,
    sseAlgorithm: envOrDefault('S3_SSE_ALGORITHM', 'AES256'),
  }
}

/** Set when boot cannot use the store; attachments stay off (`storage.disabled`). */
let objectStorageUnusable = false

export function markObjectStorageUnusable(): void {
  objectStorageUnusable = true
}

/** Test hook — clear the latch between suites. */
export function resetObjectStorageStateForTests(): void {
  objectStorageUnusable = false
}

export function objectStorageEnabled(): boolean {
  if (objectStorageUnusable) return false
  try {
    return resolveS3Config() != null
  } catch {
    return false
  }
}
