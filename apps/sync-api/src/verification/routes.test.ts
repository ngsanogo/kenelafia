/**
 * Route integration: RBAC `verification:deposit` on real paths; operator desk acts in
 * `platform_audit_log`. Needs PostgreSQL and RustFS.
 */
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import type {
  PlatformLoginResponse,
  VerificationDocumentDownloadUrlResponse,
  VerificationDocumentUploadUrlResponse,
} from '@kenelafia/api-contract'
import { createApp } from '../app.js'
import { ensureBucketReady, resetS3ClientForTests } from '../storage/s3.js'
import { requireObjectStorage } from '../test/support.js'
import { bindDeviceToRole, bootSyncApiFixture } from '../sync/testHelpers.js'

const S3_ENDPOINT = process.env.S3_ENDPOINT?.trim() || 'http://localhost:9000'
const S3_BUCKET = process.env.S3_BUCKET?.trim() || 'kenelafia'
const S3_ACCESS_KEY = process.env.S3_ACCESS_KEY?.trim() || 'kenelafia-dev'
const S3_SECRET_KEY = process.env.S3_SECRET_KEY?.trim() || 'kenelafia-dev-secret-min16'
const S3_KEYS = [
  'S3_ENDPOINT',
  'S3_PUBLIC_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'S3_REGION',
  'S3_FORCE_PATH_STYLE',
] as const

describe('verification desk routes', () => {
  let pool: pg.Pool
  const siteId = `test-site-vdesk-${randomUUID().slice(0, 8)}`
  let platformToken = ''

  beforeAll(async () => {
    const boot = await bootSyncApiFixture({ siteId, deviceId: randomUUID() })
    pool = boot.pool
    process.env.S3_ENDPOINT = S3_ENDPOINT
    process.env.S3_PUBLIC_ENDPOINT = S3_ENDPOINT
    process.env.S3_BUCKET = S3_BUCKET
    process.env.S3_ACCESS_KEY = S3_ACCESS_KEY
    process.env.S3_SECRET_KEY = S3_SECRET_KEY
    process.env.S3_REGION = process.env.S3_REGION ?? 'us-east-1'
    process.env.S3_FORCE_PATH_STYLE = 'true'
    resetS3ClientForTests()
    await requireObjectStorage(S3_ENDPOINT)
    await ensureBucketReady()
    await pool.query(`UPDATE sites SET verified_at = NULL WHERE id = $1`, [siteId])

    const login = await createApp(pool).request('/api/v1/platform/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: process.env.PLATFORM_OPERATOR_USERNAME,
        password: process.env.PLATFORM_OPERATOR_PASSWORD,
      }),
    })
    expect(login.status).toBe(200)
    platformToken = ((await login.json()) as PlatformLoginResponse).token
  })

  afterAll(async () => {
    for (const key of S3_KEYS) delete process.env[key]
    resetS3ClientForTests()
    if (!pool) return
    await pool.query('DELETE FROM platform_audit_log WHERE site_id = $1', [siteId])
    await pool?.end()
  })

  it.each([
    ['ItAdmin', 200],
    ['Physician', 200],
    ['Midwife', 200],
    ['Nurse', 403],
    ['MedicalSecretary', 403],
    ['Cashier', 403],
    ['DataEngineer', 403],
  ] as const)(
    'a %s gets %i on the facility deposit list (verification:deposit)',
    async (role, status) => {
      const bound = await bindDeviceToRole(pool, siteId, randomUUID(), randomUUID(), role)
      const res = await createApp(pool).request('/api/v1/facility/verification-documents', {
        headers: { Authorization: `Bearer ${bound.token}`, 'X-Person-Session': bound.personSession },
      })
      expect(res.status).toBe(status)
    },
  )

  it('journals the operator attaching, completing and downloading a document', async () => {
    const app = createApp(pool)
    const operatorHeaders = {
      Authorization: `Bearer ${platformToken}`,
      'Content-Type': 'application/json',
    }
    const bytes = new TextEncoder().encode('%PDF-1.4 synthetic practice authorisation\n')
    const sha256 = createHash('sha256').update(bytes).digest('hex')

    const begun = await app.request(
      `/api/v1/platform/sites/${siteId}/verification-documents/upload-url`,
      {
        method: 'POST',
        headers: operatorHeaders,
        body: JSON.stringify({
          kind: 'practice_authorization',
          fileName: 'authorisation.pdf',
          contentType: 'application/pdf',
          size: bytes.byteLength,
          sha256,
        }),
      },
    )
    expect(begun.status).toBe(200)
    const upload = (await begun.json()) as VerificationDocumentUploadUrlResponse
    const put = await fetch(upload.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: bytes,
    })
    expect(put.ok).toBe(true)

    const completed = await app.request(
      `/api/v1/platform/sites/${siteId}/verification-documents/${upload.documentId}/complete`,
      { method: 'POST', headers: operatorHeaders, body: JSON.stringify({ sha256 }) },
    )
    expect(completed.status).toBe(200)

    const download = await app.request(
      `/api/v1/platform/sites/${siteId}/verification-documents/${upload.documentId}/download-url`,
      { headers: operatorHeaders },
    )
    expect(download.status).toBe(200)
    const url = (await download.json()) as VerificationDocumentDownloadUrlResponse
    expect(Buffer.from(await (await fetch(url.downloadUrl)).arrayBuffer())).toEqual(Buffer.from(bytes))

    const { rows } = await pool.query<{ action: string; operator_id: string | null; detail: unknown }>(
      `SELECT action, operator_id, detail FROM platform_audit_log
        WHERE site_id = $1 AND action LIKE 'site.verification-document-%'
        ORDER BY at, action`,
      [siteId],
    )
    expect(rows.map((r) => r.action)).toEqual([
      'site.verification-document-upload',
      'site.verification-document-complete',
      'site.verification-document-download',
    ])
    for (const row of rows) {
      expect(row.operator_id).toBeTruthy()
      expect(row.detail).toEqual({ documentId: upload.documentId, kind: 'practice_authorization' })
    }
  })
})
