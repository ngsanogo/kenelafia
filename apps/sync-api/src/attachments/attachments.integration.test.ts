import { createHash, randomUUID } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import pg from 'pg'
import { HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import {
  attachmentObjectPrefix,
  attachmentUploadKey,
  attachmentVerifiedKey,
} from '@kenelafia/api-contract'
import '@kenelafia/config/env/load'
import { createApp } from '../app.js'
import { createPool, runMigrations, databaseUrl, withTenant } from '../db/db.js'
import { ensurePlatformOperator } from '../platform/bootstrap.js'
import {
  classifyS3Error,
  deleteAttachmentObjectsUnder,
  ensureBucketReady,
  getS3Client,
  presignAttachmentDownload,
  presignAttachmentUpload,
  resetS3ClientForTests,
} from '../storage/s3.js'
import * as s3 from '../storage/s3.js'
import { requireDatabase, requireObjectStorage, assertReady } from '../test/support.js'
import { mintPersonSession, PERSON_SESSION_HEADER } from '../auth/personSession.js'

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? databaseUrl()
const TEST_ENROLL_SECRET = 'test-enroll-secret-32-characters-long'
const TEST_PLATFORM_PASS = 'test-platform-pass-min16'

const S3_ENDPOINT = process.env.S3_ENDPOINT?.trim() ?? 'http://localhost:9000'
const S3_BUCKET = process.env.S3_BUCKET?.trim() ?? 'kenelafia'
const S3_ACCESS_KEY = process.env.S3_ACCESS_KEY?.trim() ?? 'kenelafia-dev'
const S3_SECRET_KEY = process.env.S3_SECRET_KEY?.trim() ?? 'kenelafia-dev-secret-min16'

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function mutatingHeaders(token: string, personSession: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    [PERSON_SESSION_HEADER]: personSession,
    'Content-Type': 'application/json',
  }
}

describe('attachment object storage (RustFS integration)', () => {
  let pool: pg.Pool
  const siteId = `attach-s3-${Date.now()}`
  const deviceId = randomUUID()
  let token = ''
  let personSession = ''

  beforeAll(async () => {
    delete process.env.S3_OPTIONAL
    process.env.S3_ENDPOINT = S3_ENDPOINT
    // Presigns must hit the same local store the test PUTs to — a developer HTTPS public
    // endpoint with a private CA would make every PUT fail with SELF_SIGNED_CERT_IN_CHAIN.
    process.env.S3_PUBLIC_ENDPOINT = S3_ENDPOINT
    process.env.S3_BUCKET = S3_BUCKET
    process.env.S3_ACCESS_KEY = S3_ACCESS_KEY
    process.env.S3_SECRET_KEY = S3_SECRET_KEY
    process.env.S3_REGION = process.env.S3_REGION ?? 'us-east-1'
    process.env.S3_FORCE_PATH_STYLE = 'true'
    resetS3ClientForTests()

    process.env.DATABASE_URL = TEST_DB
    process.env.SYNC_ENROLL_SECRET = TEST_ENROLL_SECRET
    process.env.SYNC_PAYLOAD_SECRET = 'test-payload-secret-min32-characters!!'
    process.env.SYNC_EXPOSE_DEV_ENROLL_SECRET = 'true'
    process.env.PLATFORM_OPERATOR_USERNAME = 'platform'
    process.env.PLATFORM_OPERATOR_PASSWORD = TEST_PLATFORM_PASS

    pool = createPool()
    await requireDatabase(pool)
    await requireObjectStorage(S3_ENDPOINT)

    await runMigrations(pool)
    await ensurePlatformOperator(pool)
    await ensureBucketReady()

    const app = createApp(pool)
    const enroll = await app.request('/api/v1/enroll', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sync-Enroll-Secret': TEST_ENROLL_SECRET,
      },
      body: JSON.stringify({
        siteId,
        siteName: 'CSCOM Attach S3',
        codePrefix: 'CSA',
        deviceId,
        deviceLabel: 'Poste attach test',
      }),
    })
    expect(enroll.status).toBe(200)
    const body = (await enroll.json()) as { token: string }
    token = body.token

    // The attachment routes require a clinical role. Bind the device
    // to a signed-in Physician, exactly as real use does.
    const attachUser = '00000000-0000-4000-8000-0000000000c9'
    await pool.query(
      `INSERT INTO facility_users (site_id, user_id, username, name, role, password_hash)
       VALUES ($1, $2, 'attach-medecin', 'Attach Physician', 'Physician', $3)
       ON CONFLICT (site_id, user_id) DO NOTHING`,
      [siteId, attachUser, JSON.stringify({ salt: 's', hash: 'h', iterations: 1 })],
    )
    await pool.query('UPDATE devices SET user_id = $1 WHERE id = $2', [attachUser, deviceId])
    personSession = (await mintPersonSession({ userId: attachUser, siteId, deviceId })).token
  })

  afterAll(async () => {
    if (!pool) return
    // Catalog-derived sweep — covers every site_id table (including any added later). Note the S3
    // OBJECTS are removed by the round-trip tests themselves; this clears the DB rows.
    await pool.end()
    delete process.env.S3_ENDPOINT
    delete process.env.S3_PUBLIC_ENDPOINT
    delete process.env.S3_BUCKET
    delete process.env.S3_ACCESS_KEY
    delete process.env.S3_SECRET_KEY
    delete process.env.S3_SSE_ALGORITHM
    resetS3ClientForTests()
  })

  // What the real client sends: the object is a DEK-sealed envelope, and the server refuses
  // any other declared type.
  const CONTENT_TYPE = 'application/octet-stream'

  async function registerUpload(attachmentId: string, bytes: Uint8Array) {
    const res = await createApp(pool).request(`/api/v1/sync/attachments/${attachmentId}/upload-url`, {
      method: 'POST',
      headers: mutatingHeaders(token, personSession),
      body: JSON.stringify({
        sha256: sha256Hex(bytes),
        size: bytes.byteLength,
        contentType: CONTENT_TYPE,
      }),
    })
    return res
  }

  /** PUT through a presigned URL. Must send the type it was signed for: SigV4 signs Content-Type. */
  async function putBytes(uploadUrl: string, bytes: Uint8Array): Promise<Response> {
    return fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': CONTENT_TYPE }, body: bytes })
  }

  async function complete(attachmentId: string, sha256: string): Promise<Response> {
    return createApp(pool).request(`/api/v1/sync/attachments/${attachmentId}/complete`, {
      method: 'POST',
      headers: mutatingHeaders(token, personSession),
      body: JSON.stringify({ sha256 }),
    })
  }

  /** upload-url → PUT → complete, asserting each step; returns what a real client would hold. */
  async function uploadAndComplete(attachmentId: string, bytes: Uint8Array) {
    const up = await registerUpload(attachmentId, bytes)
    expect(up.status).toBe(200)
    const { uploadUrl, objectKey: uploadKey } = (await up.json()) as {
      uploadUrl: string
      objectKey: string
    }
    expect((await putBytes(uploadUrl, bytes)).ok).toBe(true)
    const done = await complete(attachmentId, sha256Hex(bytes))
    expect(done.status).toBe(200)
    const { objectKey: verifiedKey } = (await done.json()) as { objectKey: string }
    return { uploadUrl, uploadKey, verifiedKey }
  }

  /** Download through the API exactly as a second workstation would, and return the digest served. */
  async function servedDigest(attachmentId: string): Promise<{ sha256: string; objectKey: string }> {
    const res = await createApp(pool).request(`/api/v1/sync/attachments/${attachmentId}/download-url`, {
      headers: { Authorization: `Bearer ${token}`, [PERSON_SESSION_HEADER]: personSession },
    })
    expect(res.status).toBe(200)
    const { downloadUrl, objectKey } = (await res.json()) as { downloadUrl: string; objectKey: string }
    const got = await fetch(downloadUrl)
    expect(got.ok).toBe(true)
    return { sha256: sha256Hex(new Uint8Array(await got.arrayBuffer())), objectKey }
  }

  /** HEAD straight on the store. A real 404 is `null`; anything else fails the test loudly. */
  async function headObject(key: string): Promise<{ serverSideEncryption?: string } | null> {
    try {
      const res = await getS3Client()!.send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key: key }))
      return { serverSideEncryption: res.ServerSideEncryption }
    } catch (err) {
      if (classifyS3Error(err) === 'not_found') return null
      throw err
    }
  }

  async function keysUnder(prefix: string): Promise<string[]> {
    const res = await getS3Client()!.send(
      new ListObjectsV2Command({ Bucket: S3_BUCKET, Prefix: prefix }),
    )
    return (res.Contents ?? []).flatMap((o) => (o.Key ? [o.Key.slice(prefix.length)] : []))
  }

  async function readRow(attachmentId: string) {
    return withTenant(pool, siteId, (client) =>
      client
        .query<{ status: string; object_key: string; sha256: string }>(
          'SELECT status, object_key, sha256 FROM attachment_objects WHERE site_id = $1 AND attachment_id = $2',
          [siteId, attachmentId],
        )
        .then((r) => r.rows[0]),
    )
  }

  it('upload-url → PUT → complete → download-url round-trip serves the verified object', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000d1'
    const bytes = new TextEncoder().encode('kenelafia-attachment-integration-test')
    const sha256 = sha256Hex(bytes)

    const { uploadKey, verifiedKey } = await uploadAndComplete(attachmentId, bytes)

    // The client writes the upload key; the server answers with the key IT wrote after verifying.
    expect(uploadKey).toBe(attachmentUploadKey(siteId, attachmentId))
    expect(verifiedKey).toBe(attachmentVerifiedKey(siteId, attachmentId, sha256))
    // The upload is dropped once the row is committed — only the verified object remains.
    expect(await keysUnder(attachmentObjectPrefix(siteId, attachmentId))).toEqual([`/sha256-${sha256}`])
    expect(await readRow(attachmentId)).toMatchObject({ status: 'ready', object_key: verifiedKey })

    expect(await servedDigest(attachmentId)).toEqual({ sha256, objectKey: verifiedKey })
  })

  it('stores the served object encrypted at rest', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000d2'
    const { verifiedKey } = await uploadAndComplete(
      attachmentId,
      new TextEncoder().encode('kenelafia-attachment-at-rest-encryption'),
    )
    // The store must SAY it encrypted the object that is served. A silent no-op would mean patient
    // X-rays in clear text on the volume, which is exactly what §5 forbids.
    expect((await headObject(verifiedKey))?.serverSideEncryption).toBe('AES256')
  })

  /**
   * The hole this design closes: a presigned PUT stays valid for its whole TTL,
   * and S3 has no write-once, so the same URL accepts different bytes of the same length AFTER the
   * attachment was verified. When the upload key was also the served key, those bytes were what
   * every other workstation downloaded — verified by nothing.
   *
   * Oracle: serve the upload key again (or promote on every `complete`) and the served digest below
   * becomes the tampered one.
   */
  it('a re-PUT with the still-valid upload URL after ready changes nothing that is served', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000d7'
    const bytes = new TextEncoder().encode('kenelafia-attachment-verified-original')
    const tampered = new Uint8Array(bytes.byteLength).fill(0x58)
    const { uploadUrl, verifiedKey } = await uploadAndComplete(attachmentId, bytes)

    // Precondition that makes this test mean something: the store really accepts the second PUT.
    expect((await putBytes(uploadUrl, tampered)).status).toBe(200)
    expect(await servedDigest(attachmentId)).toEqual({
      sha256: sha256Hex(bytes),
      objectKey: verifiedKey,
    })

    // A second `complete` is idempotent: it does not promote the tampered upload over the verified one.
    const again = await complete(attachmentId, sha256Hex(bytes))
    expect(again.status).toBe(200)
    expect(((await again.json()) as { objectKey: string }).objectKey).toBe(verifiedKey)
    expect(await servedDigest(attachmentId)).toEqual({
      sha256: sha256Hex(bytes),
      objectKey: verifiedKey,
    })
  })

  it('refuses to re-register a ready attachment (409) and leaves its row untouched', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000d8'
    const bytes = new TextEncoder().encode('kenelafia-attachment-ready-is-immutable')
    const { verifiedKey } = await uploadAndComplete(attachmentId, bytes)

    const other = new TextEncoder().encode('kenelafia-attachment-a-different-file')
    for (const attempt of [bytes, other]) {
      const res = await registerUpload(attachmentId, attempt)
      expect(res.status).toBe(409)
      expect(((await res.json()) as { code?: string }).code).toBe('attachment.already_ready')
    }
    // Oracle: a re-registration must never reopen a ready attachment's upload.
    expect(await readRow(attachmentId)).toEqual({
      status: 'ready',
      object_key: verifiedKey,
      sha256: sha256Hex(bytes),
    })
  })

  /**
   * At-rest encryption is re-verified on `complete`, on the store's own answer to the write of
   * the object that will be served. Here that answer carries no encryption — a bucket that silently
   * lost its SSE default, which a beta object store makes possible. Only the write is
   * stood in for; the upload, the read-back and the digest check run against the real RustFS.
   */
  it('refuses to mark ready when the verified object is not encrypted at rest (#349)', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000d4'
    const bytes = new TextEncoder().encode('kenelafia-attachment-unencrypted-at-rest')
    const up = await registerUpload(attachmentId, bytes)
    const { uploadUrl } = (await up.json()) as { uploadUrl: string }
    expect((await putBytes(uploadUrl, bytes)).ok).toBe(true)

    const writeSpy = vi
      .spyOn(s3, 'writeAttachmentObject')
      .mockResolvedValue({ ok: true, serverSideEncryption: undefined })
    const res = await complete(attachmentId, sha256Hex(bytes))
    expect(writeSpy).toHaveBeenCalledTimes(1)
    writeSpy.mockRestore()

    // Fail-closed: refused with the dedicated code, never blessed. Oracle: dropping the SSE check
    // makes this a 200 `{ status: 'ready' }`.
    expect(res.status).toBe(500)
    expect(((await res.json()) as { code?: string }).code).toBe('attachment.encryption_missing')
    // ...and the row is NOT flipped to ready, so the client keeps retrying rather than trusting it.
    expect((await readRow(attachmentId))?.status).toBe('pending')
  })

  /**
   * `complete` verifies the stored bytes' SHA-256, not only the client's self-asserted
   * digest. PUT different bytes than registered → refuse checksum_mismatch.
   */
  it('refuses to mark ready when stored bytes do not match the registered sha256 (#26)', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000d5'
    const claimed = new TextEncoder().encode('kenelafia-attachment-bytes-AAA')
    const actual = new TextEncoder().encode('kenelafia-attachment-bytes-BBB')
    // Same length so the size check passes; different content so only the digest can refuse.
    expect(actual.byteLength).toBe(claimed.byteLength)

    const up = await registerUpload(attachmentId, claimed)
    expect(up.status).toBe(200)
    const { uploadUrl } = (await up.json()) as { uploadUrl: string }
    expect((await putBytes(uploadUrl, actual)).ok).toBe(true)

    const res = await complete(attachmentId, sha256Hex(claimed))
    expect(res.status).toBe(400)
    // The exact code, not a /mismatch/ pattern: `attachment.size_mismatch` is ALSO a 400 whose title
    // says "mismatch", so a pattern would stay green if the refusal came from the wrong check.
    expect(((await res.json()) as { code?: string }).code).toBe('attachment.checksum_mismatch')
    expect((await readRow(attachmentId))?.status).toBe('pending')
    // Nothing was written to a key that looks verified, under either digest.
    expect(await keysUnder(attachmentObjectPrefix(siteId, attachmentId))).toEqual(['/upload'])
  })

  /**
   * When the upload cannot be READ back (timeout, refusal, network), complete refuses with
   * `storage.unavailable` — never `ready`, and never a 404 for an object that may be sitting intact.
   */
  it('refuses to mark ready, as storage.unavailable, when the upload cannot be read back (#26)', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000d6'
    const bytes = new TextEncoder().encode('kenelafia-attachment-unreadable-on-hash')
    const up = await registerUpload(attachmentId, bytes)
    const { uploadUrl } = (await up.json()) as { uploadUrl: string }
    expect((await putBytes(uploadUrl, bytes)).ok).toBe(true)

    const readSpy = vi
      .spyOn(s3, 'readAttachmentObject')
      .mockResolvedValue({ ok: false, reason: 'timeout' })
    const res = await complete(attachmentId, sha256Hex(bytes))
    readSpy.mockRestore()

    expect(res.status).toBe(503)
    expect(((await res.json()) as { code?: string }).code).toBe('storage.unavailable')
    expect((await readRow(attachmentId))?.status).toBe('pending')
  })

  /**
   * The compare-and-set that commits `ready`. The bytes check out, but the registration
   * moves between the verification and the commit. Driven for real against PostgreSQL: the store
   * write is where the concurrent request "happens" (it is the step that runs between the two).
   */
  describe('complete when the registration moves during verification', () => {
    it('answers checksum_mismatch when the row was re-registered with another digest', async () => {
      assertReady(token, 'token')
      const attachmentId = '00000000-0000-4000-8000-0000000000d9'
      const bytes = new TextEncoder().encode('kenelafia-attachment-cas-reregistered')
      const up = await registerUpload(attachmentId, bytes)
      const { uploadUrl } = (await up.json()) as { uploadUrl: string }
      expect((await putBytes(uploadUrl, bytes)).ok).toBe(true)

      const realWrite = s3.writeAttachmentObject
      const writeSpy = vi.spyOn(s3, 'writeAttachmentObject').mockImplementation(async (key, body) => {
        const written = await realWrite(key, body)
        // Another request re-registers the same attachment with a different file meanwhile.
        const other = new TextEncoder().encode('kenelafia-attachment-cas-a-newer-file')
        expect((await registerUpload(attachmentId, other)).status).toBe(200)
        return written
      })
      const res = await complete(attachmentId, sha256Hex(bytes))
      writeSpy.mockRestore()

      // Oracle: an unconditional `UPDATE … SET status = 'ready'` answers 200 and points the row at
      // bytes it no longer registers.
      expect(res.status).toBe(400)
      expect(((await res.json()) as { code?: string }).code).toBe('attachment.checksum_mismatch')
      expect((await readRow(attachmentId))?.status).toBe('pending')
    })

    it('answers ready, idempotently, when a concurrent complete of the same file won', async () => {
      assertReady(token, 'token')
      const attachmentId = '00000000-0000-4000-8000-0000000000da'
      const bytes = new TextEncoder().encode('kenelafia-attachment-cas-concurrent-winner')
      const sha256 = sha256Hex(bytes)
      const verifiedKey = attachmentVerifiedKey(siteId, attachmentId, sha256)
      const up = await registerUpload(attachmentId, bytes)
      const { uploadUrl } = (await up.json()) as { uploadUrl: string }
      expect((await putBytes(uploadUrl, bytes)).ok).toBe(true)

      const realWrite = s3.writeAttachmentObject
      const writeSpy = vi.spyOn(s3, 'writeAttachmentObject').mockImplementation(async (key, body) => {
        const written = await realWrite(key, body)
        // The other request commits the same registration first.
        await withTenant(pool, siteId, (client) =>
          client.query(
            `UPDATE attachment_objects SET status = 'ready', object_key = $3, uploaded_at = now()
             WHERE site_id = $1 AND attachment_id = $2`,
            [siteId, attachmentId, verifiedKey],
          ),
        )
        return written
      })
      const res = await complete(attachmentId, sha256)
      writeSpy.mockRestore()

      expect(res.status).toBe(200)
      expect(((await res.json()) as { objectKey: string }).objectKey).toBe(verifiedKey)
      expect(await servedDigest(attachmentId)).toEqual({ sha256, objectKey: verifiedKey })
    })
  })

  /**
   * An upload that lands after its registration was erased (a presigned PUT outlives an erasure by up
   * to its TTL) has no row, so no purge would ever name it. The `complete` that follows is the moment
   * the server learns it exists — it must delete it then.
   */
  it('complete for an unregistered attachment sweeps the orphan upload and answers not_registered', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000db'
    const bytes = new TextEncoder().encode('kenelafia-attachment-orphan-after-erasure')
    const presigned = await presignAttachmentUpload(siteId, attachmentId, CONTENT_TYPE, bytes.byteLength)
    expect((await putBytes(presigned!.uploadUrl, bytes)).ok).toBe(true)
    expect(await keysUnder(attachmentObjectPrefix(siteId, attachmentId))).toEqual(['/upload'])

    const res = await complete(attachmentId, sha256Hex(bytes))

    expect(res.status).toBe(404)
    expect(((await res.json()) as { code?: string }).code).toBe('attachment.not_registered')
    expect(await keysUnder(attachmentObjectPrefix(siteId, attachmentId))).toEqual([])
  })

  /**
   * RGPD Art. 17: erasure must remove both the verified object and any leftover upload (a re-PUT
   * after `ready` leaves one beside it), and be idempotent.
   */
  it('erases every object under the attachment prefix, idempotently (M-4)', async () => {
    assertReady(token, 'token')
    const attachmentId = '00000000-0000-4000-8000-0000000000d3'
    const bytes = new TextEncoder().encode('kenelafia-attachment-to-erase')
    const { uploadUrl } = await uploadAndComplete(attachmentId, bytes)
    expect((await putBytes(uploadUrl, bytes)).ok).toBe(true)
    const prefix = attachmentObjectPrefix(siteId, attachmentId)
    expect((await keysUnder(prefix)).sort()).toEqual([`/sha256-${sha256Hex(bytes)}`, '/upload'])

    expect(await deleteAttachmentObjectsUnder(prefix)).toEqual({ ok: true, deleted: 2 })
    expect(await keysUnder(prefix)).toEqual([])
    // Idempotent: erasing an already-empty prefix is still a success (a re-pushed tombstone is safe).
    expect(await deleteAttachmentObjectsUnder(prefix)).toEqual({ ok: true, deleted: 0 })
    // And the helper refuses anything wider than one attachment or one site's attachments.
    await expect(deleteAttachmentObjectsUnder(`${siteId}/`)).rejects.toThrow(/refusing a prefix/)
  })

  /**
   * A deleted or erased attachment must not come back through a retry.
   *
   * The real sequence: workstation A uploads and completes, another workstation's tombstone purges
   * the registration and the objects, and A — which never saw its `complete` answer —
   * retries. The routes must refuse rather than resurrect the erased bytes.
   */
  describe('an attachment whose entity is deleted or erased (#65)', () => {
    /** The tombstone as the server stores it; RLS does not apply to this superuser pool. */
    async function tombstone(attachmentId: string, column: 'deleted_at' | 'purged_at' = 'deleted_at') {
      await pool.query(
        `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, deleted_at, purged_at)
         VALUES ($1, $2, 'Attachment', '{}'::jsonb, 2, '000000000000900:00000:dev', now(),
                 ${column === 'purged_at' ? 'now()' : 'NULL'})
         ON CONFLICT (site_id, entity_type, id) DO UPDATE SET deleted_at = now()`,
        [attachmentId, siteId],
      )
    }

    it('refuses to re-register a tombstoned attachment after its purge, and keeps nothing', async () => {
      assertReady(token, 'token')
      const attachmentId = '00000000-0000-4000-8000-0000000000e1'
      const bytes = new TextEncoder().encode('kenelafia-attachment-deleted-elsewhere')
      await uploadAndComplete(attachmentId, bytes)
      // Another workstation deletes it: tombstone stored, then the post-commit purge.
      await tombstone(attachmentId)
      await pool.query('DELETE FROM attachment_objects WHERE site_id = $1 AND attachment_id = $2', [
        siteId,
        attachmentId,
      ])
      await deleteAttachmentObjectsUnder(attachmentObjectPrefix(siteId, attachmentId))

      // A retries its upload.
      const retry = await registerUpload(attachmentId, bytes)
      expect(retry.status).toBe(410)
      expect(await retry.json()).toMatchObject({ code: 'attachment.deleted' })
      expect(await readRow(attachmentId)).toBeUndefined()
      expect(await keysUnder(attachmentObjectPrefix(siteId, attachmentId))).toEqual([])
    })

    it('refuses an id that only the erasure feed still names', async () => {
      assertReady(token, 'token')
      const attachmentId = '00000000-0000-4000-8000-0000000000e2'
      await pool.query(
        `INSERT INTO entity_purges (site_id, entity_type, entity_id) VALUES ($1, 'Attachment', $2)`,
        [siteId, attachmentId],
      )
      const res = await registerUpload(attachmentId, new TextEncoder().encode('erased'))
      expect(res.status).toBe(410)
      expect(await res.json()).toMatchObject({ code: 'attachment.deleted' })
      expect(await readRow(attachmentId)).toBeUndefined()
    })

    it('does not promote a registration that raced in beside the tombstone, and sweeps its bytes', async () => {
      assertReady(token, 'token')
      const attachmentId = '00000000-0000-4000-8000-0000000000e3'
      const bytes = new TextEncoder().encode('kenelafia-attachment-racing-a-tombstone')
      const up = await registerUpload(attachmentId, bytes)
      expect(up.status).toBe(200)
      const { uploadUrl } = (await up.json()) as { uploadUrl: string }
      expect((await putBytes(uploadUrl, bytes)).ok).toBe(true)
      // The tombstone lands after the registration and before `complete`.
      await tombstone(attachmentId)

      const done = await complete(attachmentId, sha256Hex(bytes))
      expect(done.status).toBe(410)
      expect(await done.json()).toMatchObject({ code: 'attachment.deleted' })
      expect(await readRow(attachmentId)).toBeUndefined()
      expect(await keysUnder(attachmentObjectPrefix(siteId, attachmentId))).toEqual([])
    })

    it('never serves a ready object whose entity was erased, and finishes the purge instead', async () => {
      assertReady(token, 'token')
      const attachmentId = '00000000-0000-4000-8000-0000000000e4'
      await uploadAndComplete(attachmentId, new TextEncoder().encode('kenelafia-attachment-erased'))
      // Erased, but the post-commit purge never reached the store: the ready row is still there.
      await tombstone(attachmentId, 'purged_at')

      const res = await createApp(pool).request(
        `/api/v1/sync/attachments/${attachmentId}/download-url`,
        {
          headers: { Authorization: `Bearer ${token}`, [PERSON_SESSION_HEADER]: personSession },
        },
      )
      expect(res.status).toBe(410)
      expect(await res.json()).toMatchObject({ code: 'attachment.deleted' })
      expect(await readRow(attachmentId)).toBeUndefined()
      expect(await keysUnder(attachmentObjectPrefix(siteId, attachmentId))).toEqual([])
    })

    it('still registers a live attachment whose id shares nothing with a deleted one', async () => {
      assertReady(token, 'token')
      const res = await registerUpload(
        '00000000-0000-4000-8000-0000000000e5',
        new TextEncoder().encode('kenelafia-attachment-alive'),
      )
      expect(res.status).toBe(200)
    })
  })

  /**
   * The download presign forces the browser to treat the object as an opaque download, so a
   * stored object can never execute as XSS in the storage origin regardless of its stored type.
   */
  it('download presign forces attachment disposition and an opaque content type (m-2)', async () => {
    const presigned = await presignAttachmentDownload(
      attachmentVerifiedKey(siteId, '00000000-0000-4000-8000-0000000000d1', 'a'.repeat(64)),
    )
    const url = decodeURIComponent(presigned?.downloadUrl ?? '')
    expect(url).toContain('response-content-disposition=attachment')
    expect(url).toContain('response-content-type=application/octet-stream')
  })
})
