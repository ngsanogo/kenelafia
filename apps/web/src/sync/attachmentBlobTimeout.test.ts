import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// This suite is precisely about the path the sibling suite disables, so it declares its own mock.
vi.mock('./attachmentStorage', () => ({
  objectStorageConfigured: vi.fn(() => true),
}))

import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { addAttachment } from '@/repo/attachments'
import { syncAttachmentBlobs } from './attachmentSync'

/** `RequestInfo | URL` has no useful default stringification — resolve it explicitly. */
function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

/**
 * The presigned PUT/GET run before push and pull, so a half-open connection to the object store
 * (flaky link, container restart mid-transfer) would hang the whole sync engine without a timeout.
 *
 * The oracle is the absence of a hang: with the bound removed, this suite times out instead of
 * failing an assertion.
 */
let db: KenelafiaDB
let repos: Repositories
let keyProvider: SessionKeyProvider
let counter = 0

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
}

beforeEach(async () => {
  db = openDb(`test-blob-timeout-${counter++}`)
  keyProvider = new SessionKeyProvider()
  keyProvider.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, keyProvider)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  await db.users.put({
    id: ctx.userId,
    role: ctx.role,
    username: 'u',
  } as unknown as Parameters<typeof db.users.put>[0])
})

afterEach(async () => {
  db.close()
  await db.delete()
})

async function pendingAttachment() {
  const att = await addAttachment(
    db,
    repos,
    {
      patientId: 'p1',
      contentType: 'application/pdf',
      fileName: 'scan.pdf',
      bytes: new TextEncoder().encode('x-ray bytes').buffer,
    },
    ctx,
  )
  await db.attachments.update(att.id, { uploadStatus: 'pending-upload' })
  return att
}

describe('attachment blob transfer', () => {
  it('gives up on a half-open object-store connection instead of freezing the sync engine', async () => {
    const att = await pendingAttachment()

    // The API call answers normally; the presigned transfer never settles — exactly what a
    // half-open TCP connection looks like to `fetch`.
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input)
      if (url.includes('/upload-url')) {
        return new Response(
          JSON.stringify({ uploadUrl: 'https://objects.example/presigned', objectKey: 'k' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      // Never resolves on its own — only the AbortController can end it.
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })

    const report = await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
      fetchFn: fetchFn as unknown as typeof fetch,
      keyProvider,
      blobTimeoutMs: 50,
    })

    expect(report.uploadsAttempted).toBe(1)
    expect(report.uploadsCompleted).toBe(0)

    // And the row is left retryable, not stranded mid-flight.
    const stored = await repos.attachments.get(att.id)
    expect(stored?.uploadStatus).toBe('pending-upload')
  })

  it('does not send the device bearer to the presigned object-store URL', async () => {
    await pendingAttachment()

    const seen: { url: string; auth: string | null }[] = []
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input)
      seen.push({ url, auth: new Headers(init?.headers).get('Authorization') })
      if (url.includes('/upload-url')) {
        return new Response(
          JSON.stringify({ uploadUrl: 'https://objects.example/presigned', objectKey: 'k' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })

    await syncAttachmentBlobs(db, repos, ctx.siteId, ctx.deviceId, {
      fetchFn: fetchFn as unknown as typeof fetch,
      keyProvider,
      token: 'device-token-abc',
      blobTimeoutMs: 50,
    })

    const presigned = seen.find((c) => c.url.includes('presigned'))
    expect(presigned, 'the presigned transfer was never attempted').toBeDefined()
    // The URL already carries its own SigV4 signature; adding our bearer would leak the device
    // token to the object store and can break the signature.
    expect(presigned?.auth).toBeNull()
  })
})
