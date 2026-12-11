import { afterEach, describe, expect, it } from 'vitest'
import { resolveS3Config } from './config.js'
import { attachmentVerifiedKey } from '@kenelafia/api-contract'
import { presignAttachmentDownload, presignAttachmentUpload, resetS3ClientForTests } from './s3.js'

/**
 * Presigned URLs must use `S3_PUBLIC_ENDPOINT` (SigV4 Host), not the internal Docker name — pure
 * `getSignedUrl` tests, no RustFS.
 */

const SITE_ID = '11111111-1111-4111-8111-111111111111'
const ATTACHMENT_ID = '22222222-2222-4222-8222-222222222222'

const S3_KEYS = [
  'S3_ENDPOINT',
  'S3_PUBLIC_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'S3_REGION',
  'S3_FORCE_PATH_STYLE',
] as const

function setS3Env(overrides: Partial<Record<(typeof S3_KEYS)[number], string>>): void {
  delete process.env.S3_OPTIONAL
  process.env.S3_ENDPOINT = 'http://rustfs:9000'
  process.env.S3_BUCKET = 'kenelafia'
  process.env.S3_ACCESS_KEY = 'test-access-key'
  process.env.S3_SECRET_KEY = 'test-secret-key-min16'
  process.env.S3_REGION = 'us-east-1'
  process.env.S3_FORCE_PATH_STYLE = 'true'
  delete process.env.S3_PUBLIC_ENDPOINT
  for (const [key, value] of Object.entries(overrides)) process.env[key] = value
  resetS3ClientForTests()
}

afterEach(() => {
  for (const key of S3_KEYS) delete process.env[key]
  delete process.env.S3_OPTIONAL
  delete process.env.S3_OPTIONAL_FORCE
  delete process.env.NODE_ENV
  resetS3ClientForTests()
})

describe('resolveS3Config', () => {
  it('defaults publicEndpoint to endpoint when unset (native dev: both are localhost)', () => {
    setS3Env({ S3_ENDPOINT: 'http://localhost:9000' })
    expect(resolveS3Config()?.publicEndpoint).toBe('http://localhost:9000')
  })

  it('keeps publicEndpoint distinct from the internal endpoint when set', () => {
    setS3Env({ S3_PUBLIC_ENDPOINT: 'https://storage.kenelafia.example' })
    const cfg = resolveS3Config()
    expect(cfg?.endpoint).toBe('http://rustfs:9000')
    expect(cfg?.publicEndpoint).toBe('https://storage.kenelafia.example')
  })

  it('is disabled when no endpoint is configured AND S3_OPTIONAL=true', () => {
    setS3Env({})
    delete process.env.S3_ENDPOINT
    process.env.S3_OPTIONAL = 'true'
    resetS3ClientForTests()
    expect(resolveS3Config()).toBeNull()
  })

  it('refuses S3_OPTIONAL=true in production without S3_OPTIONAL_FORCE', () => {
    setS3Env({})
    delete process.env.S3_ENDPOINT
    process.env.S3_OPTIONAL = 'true'
    process.env.NODE_ENV = 'production'
    resetS3ClientForTests()
    expect(() => resolveS3Config()).toThrow(/S3_OPTIONAL_FORCE/)
  })

  it('allows S3_OPTIONAL=true in production when S3_OPTIONAL_FORCE=true', () => {
    setS3Env({})
    delete process.env.S3_ENDPOINT
    process.env.S3_OPTIONAL = 'true'
    process.env.S3_OPTIONAL_FORCE = 'true'
    process.env.NODE_ENV = 'production'
    resetS3ClientForTests()
    expect(resolveS3Config()).toBeNull()
  })

  it('refuses to start with incomplete S3 when S3_OPTIONAL is not set', () => {
    delete process.env.S3_OPTIONAL
    setS3Env({})
    delete process.env.S3_ENDPOINT
    resetS3ClientForTests()
    expect(() => resolveS3Config()).toThrow(/S3_OPTIONAL/)
  })

  it('requires S3_FORCE_PATH_STYLE to be explicit true|false', () => {
    delete process.env.S3_OPTIONAL
    setS3Env({})
    delete process.env.S3_FORCE_PATH_STYLE
    resetS3ClientForTests()
    expect(() => resolveS3Config()).toThrow(/S3_FORCE_PATH_STYLE/)
  })
})

describe('presigned URLs are signed for the browser-facing host', () => {
  it('signs an upload URL for publicEndpoint, never the internal Docker name', async () => {
    setS3Env({ S3_PUBLIC_ENDPOINT: 'https://storage.kenelafia.example' })
    const presigned = await presignAttachmentUpload(SITE_ID, ATTACHMENT_ID, 'application/pdf', 1024)
    expect(presigned).not.toBeNull()
    expect(new URL(presigned!.uploadUrl).host).toBe('storage.kenelafia.example')
    expect(presigned!.uploadUrl).not.toContain('rustfs:9000')
  })

  it('signs a download URL for publicEndpoint too', async () => {
    setS3Env({ S3_PUBLIC_ENDPOINT: 'https://storage.kenelafia.example' })
    const presigned = await presignAttachmentDownload(
      attachmentVerifiedKey(SITE_ID, ATTACHMENT_ID, 'a'.repeat(64)),
    )
    expect(presigned).not.toBeNull()
    expect(new URL(presigned!.downloadUrl).host).toBe('storage.kenelafia.example')
    expect(presigned!.downloadUrl).not.toContain('rustfs:9000')
  })

  it('signature covers the public host — the signed host is the one the browser sends', async () => {
    setS3Env({ S3_PUBLIC_ENDPOINT: 'https://storage.kenelafia.example' })
    const a = await presignAttachmentUpload(SITE_ID, ATTACHMENT_ID, 'application/pdf', 1024)
    setS3Env({ S3_PUBLIC_ENDPOINT: 'https://storage.example.test' })
    const b = await presignAttachmentUpload(SITE_ID, ATTACHMENT_ID, 'application/pdf', 1024)
    const sigOf = (url: string) => new URL(url).searchParams.get('X-Amz-Signature')
    // Host is part of the signed payload.
    expect(sigOf(a!.uploadUrl)).not.toBe(sigOf(b!.uploadUrl))
  })
})
