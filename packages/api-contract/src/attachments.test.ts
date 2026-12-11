import { assert, describe, expect, it } from 'vitest'
import {
  attachmentObjectPrefix,
  attachmentUploadKey,
  attachmentVerifiedKey,
  siteAttachmentsPrefix,
  validateAttachmentCompleteRequest,
  validateAttachmentUploadUrlRequest,
} from './attachments.js'

describe('attachment wire validation', () => {
  it('accepts valid upload-url request', () => {
    const sha = 'a'.repeat(64)
    const r = validateAttachmentUploadUrlRequest({
      sha256: sha,
      size: 1024,
      contentType: 'application/octet-stream',
    })
    assert(r.ok)
    expect(r.value.sha256).toBe(sha)
  })

  it('rejects oversize upload', () => {
    const r = validateAttachmentUploadUrlRequest({
      sha256: 'b'.repeat(64),
      size: 9 * 1024 * 1024,
      contentType: 'application/octet-stream',
    })
    expect(r.ok).toBe(false)
  })

  /**
   * What reaches the object store is a DEK-sealed envelope, never the file, so the ONE honest
   * media type is `application/octet-stream` — see the note in `attachments.ts` for why an
   * allowlist naming `application/pdf` would be worse than none.
   */
  describe('contentType allowlist', () => {
    const request = (contentType: string): unknown => ({
      sha256: 'd'.repeat(64),
      size: 1024,
      contentType,
    })

    it('accepts the sealed-envelope type the client actually sends', () => {
      expect(validateAttachmentUploadUrlRequest(request('application/octet-stream')).ok).toBe(true)
    })

    it('accepts it with parameters, matching on the essence', () => {
      expect(
        validateAttachmentUploadUrlRequest(request('Application/Octet-Stream; charset=binary')).ok,
      ).toBe(true)
    })

    for (const rejected of [
      // The classic stored-XSS payload on the storage origin.
      'text/html',
      'text/html; charset=utf-8',
      'image/svg+xml',
      // Types the PRODUCT accepts — from a file, on the workstation. On this wire they can only be
      // a false claim about ciphertext, which is exactly why they are refused here.
      'application/pdf',
      'image/png',
      // Prefix and suffix games against a comparison that is not an exact set lookup.
      'application/octet-stream-evil',
      'evil/application/octet-stream',
      'application/octet',
      '',
      '   ',
    ]) {
      it(`refuses ${JSON.stringify(rejected)}`, () => {
        const r = validateAttachmentUploadUrlRequest(request(rejected))
        expect(r.ok).toBe(false)
        assert(!r.ok)
        expect(r.errors[0]?.field).toBe('contentType')
      })
    }

    it('still refuses an over-long value before looking at the allowlist', () => {
      const r = validateAttachmentUploadUrlRequest(
        request(`application/octet-stream; x=${'a'.repeat(200)}`),
      )
      expect(r.ok).toBe(false)
    })
  })

  it('validates complete request', () => {
    const r = validateAttachmentCompleteRequest({ sha256: 'c'.repeat(64) })
    expect(r.ok).toBe(true)
  })

  it('lays out one attachment under a single tenant-scoped prefix', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const prefix = attachmentObjectPrefix('site-a', id)
    expect(prefix).toBe(`site-a/attachments/${id}`)
    expect(attachmentUploadKey('site-a', id)).toBe(`${prefix}/upload`)
    // Named by the digest, lowercased: an uppercase digest from a client must not mint a second key.
    expect(attachmentVerifiedKey('site-a', id, 'AB'.repeat(32))).toBe(
      `${prefix}/sha256-${'ab'.repeat(32)}`,
    )
    // Both keys are inside the prefix erasure deletes — the whole point of the layout.
    expect(attachmentUploadKey('site-a', id).startsWith(prefix)).toBe(true)
    expect(attachmentVerifiedKey('site-a', id, 'c'.repeat(64)).startsWith(prefix)).toBe(true)
    expect(prefix.startsWith(siteAttachmentsPrefix('site-a'))).toBe(true)
    // The trailing slash is what keeps one site's offboarding off another site's objects.
    expect(attachmentObjectPrefix('site-ab', id).startsWith(siteAttachmentsPrefix('site-a'))).toBe(false)
  })
})
