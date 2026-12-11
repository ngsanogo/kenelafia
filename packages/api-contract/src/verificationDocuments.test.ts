import { describe, expect, it } from 'vitest'
import {
  sanitizeVerificationFileName,
  siteVerificationPrefix,
  validateVerificationDocumentCompleteRequest,
  validateVerificationDocumentUploadUrlRequest,
  verificationDocumentPrefix,
  verificationDocumentUploadKey,
  verificationDocumentVerifiedKey,
} from './verificationDocuments.js'

describe('verification document contract', () => {
  it('accepts a PDF deposit and sanitises a path-shaped file name', () => {
    const r = validateVerificationDocumentUploadUrlRequest({
      kind: 'practice_authorization',
      fileName: '../../Ordre/autorisation.pdf',
      sha256: 'a'.repeat(64),
      size: 1200,
      contentType: 'application/pdf',
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.fileName).toBe('autorisation.pdf')
    expect(r.value.contentType).toBe('application/pdf')
  })

  it('refuses an HTML content type (stored-XSS on the storage origin)', () => {
    const r = validateVerificationDocumentUploadUrlRequest({
      kind: 'other',
      fileName: 'x.html',
      sha256: 'b'.repeat(64),
      size: 100,
      contentType: 'text/html',
    })
    expect(r.ok).toBe(false)
  })

  it('refuses an empty or parent file name', () => {
    expect(sanitizeVerificationFileName('..')).toBeNull()
    expect(sanitizeVerificationFileName('')).toBeNull()
    expect(validateVerificationDocumentCompleteRequest({ sha256: 'c'.repeat(64) }).ok).toBe(true)
  })

  it('keeps verification keys under a site-scoped prefix distinct from attachments', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(verificationDocumentPrefix('site-a', id)).toBe(`site-a/verification/${id}`)
    expect(verificationDocumentUploadKey('site-a', id)).toBe(`site-a/verification/${id}/upload`)
    expect(verificationDocumentVerifiedKey('site-a', id, 'ab'.repeat(32))).toBe(
      `site-a/verification/${id}/sha256-${'ab'.repeat(32)}`,
    )
    expect(siteVerificationPrefix('site-a').startsWith('site-a/')).toBe(true)
    expect(siteVerificationPrefix('site-ab').startsWith(siteVerificationPrefix('site-a'))).toBe(false)
  })
})
