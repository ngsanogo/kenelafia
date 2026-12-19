import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import type { AttachmentUploadStatus } from '@kenelafia/domain/entities'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { addAttachment } from '@/repo/attachments'
import { shouldPushAttachmentChange, syncAttachmentBlobs } from './attachmentSync'
import { syncCycleOutcome } from './syncCycleOutcome'
import { clearAllSyncTokens, savePersonSession, saveSyncToken } from './config'

let db: KenelafiaDB
let counter = 0

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' }

beforeEach(async () => {
  // Object storage is a deployment setting: off unless a test switches it on, and back off after
  // each test, whatever the developer's .env says.
  vi.stubEnv('VITE_OBJECT_STORAGE', 'false')
  db = openDb(`test-attachment-sync-${counter++}`)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  // The attachments below are written by this account: transfer-state writes are made under the
  // author's own role, and an author the workstation does not know gets no context at all.
  await db.users.put({
    id: ctx.userId,
    kind: 'User',
    name: 'Dr Test',
    username: 'drtest',
    role: 'Physician',
  } as never)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await db.delete()
})

describe('shouldPushAttachmentChange', () => {
  it('blocks metadata push until binary upload is synced', async () => {
    // Repositories built WITH a DEK — as in production. Without a key, the repository writes in PLAINTEXT
    // (repository.ts:308): every sealed field then reads back from the raw row, and the suite stays
    // green on broken code.
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const p = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '1985-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const att = await addAttachment(
      db,
      repos,
      {
        patientId: p.id,
        contentType: 'application/pdf',
        fileName: 'lab.pdf',
        bytes: new TextEncoder().encode('pdf').buffer,
      },
      ctx,
    )
    expect(att.uploadStatus).toBe('local-only')
    expect(await shouldPushAttachmentChange(db, att.id, 'create')).toBe(false)

    await db.attachments.update(att.id, { uploadStatus: 'pending-upload' })
    expect(await shouldPushAttachmentChange(db, att.id, 'create')).toBe(false)

    await db.attachments.update(att.id, { uploadStatus: 'synced', objectKey: 'site-1/attachments/x' })
    expect(await shouldPushAttachmentChange(db, att.id, 'update')).toBe(true)
  })

  it('always allows delete tombstones', async () => {
    expect(await shouldPushAttachmentChange(db, 'missing-id', 'delete')).toBe(true)
  })
})

/**
 * Proves the `[del+uploadStatus]` index selects exactly the live rows per transfer state, ignoring
 * tombstones, synced and local-only rows; Dexie throws if that index is ever removed.
 */
describe('syncAttachmentBlobs — indexed selection by [del+uploadStatus] (#346)', () => {
  /** A fetch that refuses each document on its own account (a 404, not a server down, which would
   * stop the pass): the transfer cannot complete, so each selected row counts as one attempt
   * without needing a real object store. The oracle is WHICH rows are attempted. */
  const failingFetch = (() => Promise.resolve(new Response(null, { status: 404 }))) as typeof fetch

  async function seedAttachment(
    repos: Repositories,
    status: AttachmentUploadStatus,
    del: 0 | 1,
  ): Promise<string> {
    const p = await repos.patients.create(
      {
        family: 'Keïta',
        given: ['Fatou'],
        gender: 'female',
        birthDate: '1990-06-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const att = await addAttachment(
      db,
      repos,
      {
        patientId: p.id,
        contentType: 'application/pdf',
        fileName: 'scan.pdf',
        bytes: new TextEncoder().encode('scan').buffer,
      },
      ctx,
    )
    await db.attachments.update(att.id, { uploadStatus: status, del })
    return att.id
  }

  it('uploads only pending-upload/uploading live rows; downloads only pending-download without a blob', async () => {
    vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)

    // Two pending-upload + one uploading are the live upload work (3). A tombstoned pending-upload
    // (del=1), a synced row and a local-only row must not be selected.
    await seedAttachment(repos, 'pending-upload', 0)
    await seedAttachment(repos, 'pending-upload', 0)
    await seedAttachment(repos, 'uploading', 0)
    await seedAttachment(repos, 'pending-upload', 1) // tombstone — excluded by the `del` half
    await seedAttachment(repos, 'synced', 0)
    await seedAttachment(repos, 'local-only', 0)

    // One pending-download whose local bytes are absent (the download must be attempted); addAttachment
    // stored a blob, so drop it to model a row pulled from a peer that has no local copy yet.
    const toDownload = await seedAttachment(repos, 'pending-download', 0)
    await db.attachmentBlobs.delete(toDownload)

    const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
      keyProvider: kp,
      fetchFn: failingFetch,
    })

    // Exactly the three live upload rows — the tombstone/synced/local-only are excluded by the index.
    expect(report.uploadsAttempted).toBe(3)
    // Exactly the one pending-download row missing its blob.
    expect(report.downloadsAttempted).toBe(1)
  })

  it('keeps a STUCK attachment (error, local blob gone) counted every cycle — never a false green (audit #3)', async () => {
    // A pending-upload attachment whose local blob is gone models a backup restore that excluded
    // attachmentBlobs: the descriptor survives, the bytes do not.
    vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)

    const id = await seedAttachment(repos, 'pending-upload', 0)
    await db.attachmentBlobs.delete(id)

    // Cycle 1: uploadOne finds no envelope, parks the row at 'error', counts it (via the loop).
    const c1 = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, { keyProvider: kp })
    expect((await db.attachments.get(id))?.uploadStatus).toBe('error')
    expect(c1.errors).toBe(1)

    // Cycle 2+: the 'error' row matches no transfer-state query, so it is not re-attempted — but it
    // must still be counted, or syncCycleOutcome returns full_success while the attachment never
    // reached the server.
    const c2 = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, { keyProvider: kp })
    expect(c2.uploadsAttempted).toBe(0)
    expect(c2.errors).toBe(1)
    expect(
      syncCycleOutcome({
        push: { pushed: 0, acked: 0, review: 0, skipped: 0, errors: 0 },
        attachments: c2,
        auditFailed: false,
      }),
    ).toBe('partial_failure')
  })
})

describe("syncAttachmentBlobs — another workstation's attachment is its author's to send", () => {
  it("leaves a peer's row still uploading alone: no upload, no error, no state written", async () => {
    // A peer pulls the row as `pending-upload` before the author's bytes arrive; only the author's
    // own workstation may send them.
    vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const p = await repos.patients.create(
      {
        family: 'Keïta',
        given: ['Fatou'],
        gender: 'female',
        birthDate: '1990-06-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const att = await addAttachment(
      db,
      repos,
      {
        patientId: p.id,
        contentType: 'application/pdf',
        fileName: 'scan.pdf',
        bytes: new TextEncoder().encode('scan').buffer,
      },
      ctx,
    )
    // As pulled on this workstation: written on another one, bytes not here.
    await db.attachments.update(att.id, { originDeviceId: 'device-2' })
    await db.attachmentBlobs.delete(att.id)
    const fetchFn = vi.fn() as unknown as typeof fetch

    const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
      keyProvider: kp,
      fetchFn,
    })

    expect(report.uploadsAttempted).toBe(0)
    expect(report.errors).toBe(0)
    expect(fetchFn).not.toHaveBeenCalled()
    expect((await db.attachments.get(att.id))?.uploadStatus).toBe('pending-upload')
  })
})

describe('syncAttachmentBlobs — a parked row is counted once per cycle', () => {
  it('names the parked row by id in every pass, so the cycle can count it once', async () => {
    vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const p = await repos.patients.create(
      {
        family: 'Keïta',
        given: ['Fatou'],
        gender: 'female',
        birthDate: '1990-06-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const att = await addAttachment(
      db,
      repos,
      {
        patientId: p.id,
        contentType: 'application/pdf',
        fileName: 'scan.pdf',
        bytes: new TextEncoder().encode('scan').buffer,
      },
      ctx,
    )
    await db.attachments.update(att.id, { uploadStatus: 'error' })

    const first = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, { keyProvider: kp })
    const second = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, { keyProvider: kp })

    expect(first).toMatchObject({ errors: 1, failed: [att.id] })
    expect(second).toMatchObject({ errors: 1, failed: [att.id] })
  })
})

describe('syncAttachmentBlobs — an author nobody can vouch for gets no write context', () => {
  it('counts the row as an error and writes nothing in its name, instead of borrowing supervisor', async () => {
    vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const p = await repos.patients.create(
      {
        family: 'Keïta',
        given: ['Fatou'],
        gender: 'female',
        birthDate: '1990-06-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const att = await addAttachment(
      db,
      repos,
      {
        patientId: p.id,
        contentType: 'application/pdf',
        fileName: 'scan.pdf',
        bytes: new TextEncoder().encode('scan').buffer,
      },
      ctx,
    )
    // The author's account is gone from this workstation.
    await db.users.delete(ctx.userId)

    const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, { keyProvider: kp })

    expect(report.uploadsAttempted).toBe(1)
    expect(report.errors).toBe(1)
    // Nothing was written in the author's name: the row keeps its transfer state.
    expect((await db.attachments.get(att.id))?.uploadStatus).toBe('pending-upload')
  })
})

describe('syncAttachmentBlobs — the server holds a verified object', () => {
  function urlOf(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input
    return input instanceof URL ? input.href : input.url
  }
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  async function seedOne(repos: Repositories): Promise<string> {
    const p = await repos.patients.create(
      {
        family: 'Coulibaly',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1992-03-04',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const att = await addAttachment(
      db,
      repos,
      {
        patientId: p.id,
        contentType: 'application/pdf',
        fileName: 'echo.pdf',
        bytes: new TextEncoder().encode('echo').buffer,
      },
      ctx,
    )
    return att.id
  }

  /**
   * The uploader whose `complete` answer was lost: the server already verified the bytes, so
   * `upload-url` answers 409 `attachment.already_ready`. Without that branch the row would retry
   * the refused upload forever.
   */
  it('finishes with complete, without re-sending the bytes, when upload-url says already_ready', async () => {
    vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const id = await seedOne(repos)
    await db.attachments.update(id, { uploadStatus: 'pending-upload' })

    const calls: string[] = []
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = urlOf(input)
      calls.push(url)
      if (url.includes('/upload-url')) {
        return json(409, {
          code: 'attachment.already_ready',
          status: 409,
          title: 'Attachment already verified',
        })
      }
      if (url.includes('/complete')) {
        return json(200, {
          objectKey: 'site-1/attachments/x/sha256-verified',
          status: 'ready',
          serverTime: nowIso(),
        })
      }
      return json(500, {})
    })

    const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
      keyProvider: kp,
      fetchFn: fetchFn as unknown as typeof fetch,
    })

    expect(report).toMatchObject({ uploadsAttempted: 1, uploadsCompleted: 1, errors: 0 })
    // No PUT anywhere: only the two API calls.
    expect(calls).toHaveLength(2)
    expect(calls.some((u) => u.includes('/complete'))).toBe(true)
    const row = await repos.attachments.get(id)
    expect(row?.uploadStatus).toBe('synced')
    expect(row?.objectKey).toBe('site-1/attachments/x/sha256-verified')
  })

  /**
   * The server refuses an attachment deleted or erased elsewhere with `410 attachment.deleted`. The
   * row parks at `local-only` without counting an error; without the branch it would retry the
   * refused upload forever.
   */
  it.each(['/upload-url', '/complete'])(
    'stops sending an attachment the server reports deleted at %s, without counting an error',
    async (refusingRoute) => {
      vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
      const kp = new SessionKeyProvider()
      kp.setDek(await importDek(generateDek()))
      const repos = makeRepositories(db, kp)
      const id = await seedOne(repos)
      await db.attachments.update(id, { uploadStatus: 'pending-upload' })

      const calls: string[] = []
      const deleted = () =>
        json(410, { code: 'attachment.deleted', status: 410, title: 'Attachment deleted' })
      const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes(refusingRoute)) return deleted()
        if (url.includes('/upload-url')) {
          return json(200, {
            uploadUrl: 'https://objects.example/presigned-put',
            objectKey: 'site-1/attachments/x/upload',
            expiresAt: nowIso(),
          })
        }
        if (url.startsWith('https://objects.example/')) return new Response(null, { status: 200 })
        return json(500, {})
      })

      const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
        keyProvider: kp,
        fetchFn: fetchFn as unknown as typeof fetch,
      })

      expect(report).toMatchObject({ uploadsAttempted: 1, uploadsCompleted: 0, errors: 0 })
      expect((await repos.attachments.get(id))?.uploadStatus).toBe('local-only')
      // Nothing after the refusal: no bytes after a refused registration, no retry of anything.
      const refusedAt = calls.findIndex((u) => u.includes(refusingRoute))
      expect(refusedAt).toBe(calls.length - 1)

      // And the next cycle leaves it alone.
      calls.length = 0
      await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
        keyProvider: kp,
        fetchFn: fetchFn as unknown as typeof fetch,
      })
      expect(calls).toEqual([])
    },
  )

  /**
   * A server or an object store that does not answer, answers 5xx, or asks to slow down (429) would
   * refuse every other document of the pass the same way. Trying them all spends the workstation's
   * request budget on refusals, and the records' push that follows meets a 429 in its turn.
   */
  describe('a pass stops at the first failure that is not the document', () => {
    const PENDING = 5
    const unanswered = () => Promise.reject(new TypeError('Failed to fetch'))
    const problemOf = (status: number, code: string) => json(status, { code, status, title: code })

    async function pendingUploads(repos: Repositories): Promise<string[]> {
      const ids: string[] = []
      for (let i = 0; i < PENDING; i++) ids.push(await seedOne(repos))
      for (const id of ids) await db.attachments.update(id, { uploadStatus: 'pending-upload' })
      return ids
    }

    it.each([
      ['the object store does not answer', 'store', unanswered],
      [
        'the object store answers 503',
        'store',
        () => Promise.resolve(new Response(null, { status: 503 })),
      ],
      [
        'the server asks to slow down',
        '/upload-url',
        () => Promise.resolve(problemOf(429, 'rate_limited')),
      ],
      [
        'the server has no storage',
        '/upload-url',
        () => Promise.resolve(problemOf(503, 'storage.unavailable')),
      ],
      ['the server does not answer', '/upload-url', unanswered],
    ] as const)('uploads: %s', async (_case, failing, answer) => {
      vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
      const kp = new SessionKeyProvider()
      kp.setDek(await importDek(generateDek()))
      const repos = makeRepositories(db, kp)
      const ids = await pendingUploads(repos)

      const calls: string[] = []
      const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
        const url = urlOf(input)
        calls.push(url)
        const store = url.startsWith('https://objects.example/')
        if ((failing === 'store' && store) || (failing !== 'store' && url.includes(failing)))
          return answer()
        if (url.includes('/upload-url')) {
          return json(200, {
            uploadUrl: 'https://objects.example/presigned-put',
            objectKey: 'site-1/attachments/x/upload',
            expiresAt: nowIso(),
          })
        }
        if (store) return new Response(null, { status: 200 })
        return json(500, {})
      })

      const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
        keyProvider: kp,
        fetchFn: fetchFn as unknown as typeof fetch,
      })

      expect(calls.filter((u) => u.includes('/upload-url'))).toHaveLength(1)
      expect(report).toMatchObject({ uploadsAttempted: 1, uploadsCompleted: 0, errors: PENDING })
      // Every document still waits to go up, the next cycle tries again.
      for (const id of ids)
        expect((await repos.attachments.get(id))?.uploadStatus).toBe('pending-upload')
    })

    it('downloads: the server has no storage', async () => {
      vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
      const kp = new SessionKeyProvider()
      kp.setDek(await importDek(generateDek()))
      const repos = makeRepositories(db, kp)
      for (let i = 0; i < PENDING; i++) {
        const id = await seedOne(repos)
        await db.attachments.update(id, { uploadStatus: 'pending-download', objectKey: `key-${i}` })
        await db.attachmentBlobs.delete(id)
      }

      const calls: string[] = []
      const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
        calls.push(urlOf(input))
        return problemOf(503, 'storage.unavailable')
      })

      const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
        keyProvider: kp,
        fetchFn: fetchFn as unknown as typeof fetch,
      })

      expect(calls).toHaveLength(1)
      expect(report).toMatchObject({ downloadsAttempted: 1, downloadsCompleted: 0, errors: PENDING })
    })

    it("goes on past a refusal that is the document's own", async () => {
      vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
      const kp = new SessionKeyProvider()
      kp.setDek(await importDek(generateDek()))
      const repos = makeRepositories(db, kp)
      await pendingUploads(repos)

      const calls: string[] = []
      const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
        const url = urlOf(input)
        calls.push(url)
        if (url.includes('/upload-url')) {
          return json(200, {
            uploadUrl: 'https://objects.example/presigned-put',
            objectKey: 'site-1/attachments/x/upload',
            expiresAt: nowIso(),
          })
        }
        if (url.startsWith('https://objects.example/')) return new Response(null, { status: 200 })
        return problemOf(404, 'attachment.object_not_found')
      })

      const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
        keyProvider: kp,
        fetchFn: fetchFn as unknown as typeof fetch,
      })

      expect(calls.filter((u) => u.includes('/upload-url'))).toHaveLength(PENDING)
      expect(report).toMatchObject({ uploadsAttempted: PENDING, errors: PENDING })
    })
  })

  it('a download records the key the server is serving', async () => {
    vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const id = await seedOne(repos)
    await db.attachments.update(id, { uploadStatus: 'pending-download', objectKey: 'stale-key' })
    await db.attachmentBlobs.delete(id)

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = urlOf(input)
      if (url.includes('/download-url')) {
        return json(200, {
          downloadUrl: 'https://objects.example/presigned-get',
          objectKey: 'site-1/attachments/x/sha256-served',
          expiresAt: nowIso(),
        })
      }
      if (url.startsWith('https://objects.example/')) return json(200, { iv: 'aXY=', ct: 'Y3Q=' })
      return json(500, {})
    })

    const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
      keyProvider: kp,
      fetchFn: fetchFn as unknown as typeof fetch,
    })

    expect(report).toMatchObject({ downloadsAttempted: 1, downloadsCompleted: 1 })
    expect((await repos.attachments.get(id))?.objectKey).toBe('site-1/attachments/x/sha256-served')
  })

  /**
   * The object store is another origin with its own SigV4 signature in the URL. Both credentials
   * must reach the API call and neither the presigned GET.
   */
  it('sends the credentials to the sync API and neither of them to the object store', async () => {
    vi.stubEnv('VITE_OBJECT_STORAGE', 'true')
    const kp = new SessionKeyProvider()
    kp.setDek(await importDek(generateDek()))
    const repos = makeRepositories(db, kp)
    const id = await seedOne(repos)
    await db.attachments.update(id, { uploadStatus: 'pending-download', objectKey: 'stale-key' })
    await db.attachmentBlobs.delete(id)
    saveSyncToken('device-bearer', ctx.siteId)
    savePersonSession('person-jwt', ctx.siteId, Date.now() + 15 * 60_000)

    const seen = new Map<string, Headers>()
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input)
      seen.set(url.startsWith('https://objects.example/') ? 'store' : 'api', new Headers(init?.headers))
      if (url.includes('/download-url')) {
        return json(200, {
          downloadUrl: 'https://objects.example/presigned-get',
          objectKey: 'site-1/attachments/x/sha256-served',
          expiresAt: nowIso(),
        })
      }
      if (url.startsWith('https://objects.example/')) return json(200, { iv: 'aXY=', ct: 'Y3Q=' })
      return json(500, {})
    })

    try {
      const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
        keyProvider: kp,
        fetchFn: fetchFn as unknown as typeof fetch,
      })
      expect(report).toMatchObject({ downloadsCompleted: 1 })
      expect(seen.get('api')?.get('Authorization')).toBe('Bearer device-bearer')
      expect(seen.get('api')?.get('X-Person-Session')).toBe('person-jwt')
      expect(seen.get('store')?.get('Authorization')).toBeNull()
      expect(seen.get('store')?.get('X-Person-Session')).toBeNull()
    } finally {
      clearAllSyncTokens()
    }
  })
})
