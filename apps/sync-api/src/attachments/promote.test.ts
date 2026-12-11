import { createHash } from 'node:crypto'
import { describe, expect, it, vi, type Mock } from 'vitest'
import { attachmentUploadKey, attachmentVerifiedKey } from '@kenelafia/api-contract'
import { promoteAttachmentUpload, type PromotionDeps, type PromotionInput } from './promote.js'

/**
 * Every branch of the promotion against a FAKE store — no database, no RustFS. The
 * real-store half (a re-PUT after `ready` changes nothing served, the route's compare-and-set, the
 * problem codes) is proven in `attachments.integration.test.ts`.
 */

const SITE = 'site-promote'
const ID = '00000000-0000-4000-8000-0000000000e1'
const BYTES = Buffer.from('sealed-envelope-bytes')
const SHA = createHash('sha256').update(BYTES).digest('hex')
const INPUT: PromotionInput = { siteId: SITE, attachmentId: ID, sha256: SHA, size: BYTES.byteLength }
const UPLOAD = attachmentUploadKey(SITE, ID)
const VERIFIED = attachmentVerifiedKey(SITE, ID, SHA)

type FakeStore = { [K in keyof PromotionDeps]: Mock<PromotionDeps[K]> }

function fakeStore(overrides: Partial<FakeStore> = {}): FakeStore {
  const deps = {
    read: vi.fn<PromotionDeps['read']>().mockResolvedValue({ ok: true, bytes: BYTES }),
    write: vi
      .fn<PromotionDeps['write']>()
      .mockResolvedValue({ ok: true, serverSideEncryption: 'AES256' }),
    remove: vi.fn<PromotionDeps['remove']>().mockResolvedValue({ ok: true }),
    expectedEncryption: vi.fn<PromotionDeps['expectedEncryption']>().mockReturnValue('AES256'),
    ...overrides,
  }
  return deps
}

const commitWins = () => vi.fn<(key: string) => Promise<boolean>>().mockResolvedValue(true)

describe('promoteAttachmentUpload', () => {
  it('reads the upload once, writes THOSE bytes to the digest-named key, commits, then drops the upload', async () => {
    const store = fakeStore()
    const commit = commitWins()

    const outcome = await promoteAttachmentUpload(INPUT, commit, store)

    expect(outcome).toEqual({ ok: true, objectKey: VERIFIED })
    // One read of the upload key, bounded by the registered size — no second request that could see
    // a different version of the key.
    expect(store.read).toHaveBeenCalledTimes(1)
    expect(store.read).toHaveBeenCalledWith(UPLOAD, BYTES.byteLength)
    // The bytes written are the very buffer that was hashed.
    expect(store.write).toHaveBeenCalledWith(VERIFIED, BYTES)
    expect(commit).toHaveBeenCalledWith(VERIFIED)
    expect(store.remove).toHaveBeenCalledWith(UPLOAD)
    // Order: the upload is only dropped once the row points at the verified object.
    expect(commit.mock.invocationCallOrder[0]).toBeLessThan(store.remove.mock.invocationCallOrder[0])
  })

  it('accepts a digest registered in uppercase (the key is always lowercase)', async () => {
    const store = fakeStore()
    const outcome = await promoteAttachmentUpload(
      { ...INPUT, sha256: SHA.toUpperCase() },
      commitWins(),
      store,
    )
    expect(outcome).toEqual({ ok: true, objectKey: VERIFIED })
  })

  it('refuses checksum_mismatch when the uploaded bytes are not the registered ones, and writes nothing', async () => {
    const other = Buffer.alloc(BYTES.byteLength, 0x58) // same length: only the digest can catch it
    const store = fakeStore({ read: vi.fn().mockResolvedValue({ ok: true, bytes: other }) })
    const commit = commitWins()

    expect(await promoteAttachmentUpload(INPUT, commit, store)).toEqual({
      ok: false,
      refusal: 'checksum_mismatch',
    })
    expect(store.write).not.toHaveBeenCalled()
    expect(commit).not.toHaveBeenCalled()
  })

  it('refuses size_mismatch for a short upload and for one the store reports as too large', async () => {
    const short = fakeStore({ read: vi.fn().mockResolvedValue({ ok: true, bytes: BYTES.subarray(1) }) })
    expect(await promoteAttachmentUpload(INPUT, commitWins(), short)).toEqual({
      ok: false,
      refusal: 'size_mismatch',
    })
    const big = fakeStore({ read: vi.fn().mockResolvedValue({ ok: false, reason: 'too_large' }) })
    expect(await promoteAttachmentUpload(INPUT, commitWins(), big)).toEqual({
      ok: false,
      refusal: 'size_mismatch',
    })
    expect(short.write).not.toHaveBeenCalled()
    expect(big.write).not.toHaveBeenCalled()
  })

  it('says object_not_found ONLY when the store says not_found — a timeout is unavailable', async () => {
    const missing = fakeStore({ read: vi.fn().mockResolvedValue({ ok: false, reason: 'not_found' }) })
    expect(await promoteAttachmentUpload(INPUT, commitWins(), missing)).toEqual({
      ok: false,
      refusal: 'object_not_found',
    })
    for (const reason of ['timeout', 'forbidden', 'network', 'disabled'] as const) {
      const sick = fakeStore({ read: vi.fn().mockResolvedValue({ ok: false, reason }) })
      expect(await promoteAttachmentUpload(INPUT, commitWins(), sick), reason).toEqual({
        ok: false,
        refusal: 'unavailable',
      })
    }
  })

  it('refuses encryption_missing, without committing, when the store does not report the bucket algorithm', async () => {
    const store = fakeStore({
      write: vi.fn().mockResolvedValue({ ok: true, serverSideEncryption: undefined }),
    })
    const commit = commitWins()
    expect(await promoteAttachmentUpload(INPUT, commit, store)).toEqual({
      ok: false,
      refusal: 'encryption_missing',
    })
    expect(commit).not.toHaveBeenCalled()
    // The verified key is shared by every promotion of this digest and may already be committed by a
    // concurrent request — a refusal must never delete it.
    expect(store.remove).not.toHaveBeenCalled()
  })

  it('refuses encryption_missing before writing when no algorithm is configured (fail-closed)', async () => {
    const store = fakeStore({ expectedEncryption: vi.fn().mockReturnValue(null) })
    expect(await promoteAttachmentUpload(INPUT, commitWins(), store)).toEqual({
      ok: false,
      refusal: 'encryption_missing',
    })
    expect(store.write).not.toHaveBeenCalled()
  })

  it('refuses unavailable when the verified write fails, without committing', async () => {
    const store = fakeStore({ write: vi.fn().mockResolvedValue({ ok: false, reason: 'timeout' }) })
    const commit = commitWins()
    expect(await promoteAttachmentUpload(INPUT, commit, store)).toEqual({
      ok: false,
      refusal: 'unavailable',
    })
    expect(commit).not.toHaveBeenCalled()
  })

  it('reports superseded when the commit loses, and leaves the upload alone', async () => {
    const store = fakeStore()
    const commit = vi.fn<(key: string) => Promise<boolean>>().mockResolvedValue(false)
    expect(await promoteAttachmentUpload(INPUT, commit, store)).toEqual({
      ok: false,
      refusal: 'superseded',
    })
    // The row moved under us — the upload key may now hold a NEWER registration's bytes.
    expect(store.remove).not.toHaveBeenCalled()
  })

  it('still succeeds when dropping the upload fails — garbage, not a fault', async () => {
    const store = fakeStore({ remove: vi.fn().mockResolvedValue({ ok: false, reason: 'forbidden' }) })
    expect(await promoteAttachmentUpload(INPUT, commitWins(), store)).toEqual({
      ok: true,
      objectKey: VERIFIED,
    })
  })
})
