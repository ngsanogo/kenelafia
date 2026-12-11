/**
 * Facility verification desk documents — licence / order registration scans
 * the operator reviews before marking a site verified.
 *
 * These are facility KYC files, not patient attachments: plaintext PDF/JPEG/PNG on the
 * object store, never sealed under a patient DEK.
 */

import type { ValidationErrorCode } from './problems.js'
import type { ValidationResult } from './validation.js'

/** Why the facility deposited this file — geography-neutral labels, not a jurisdiction lock. */
export const VERIFICATION_DOCUMENT_KINDS = [
  'practice_authorization',
  'professional_order',
  'other',
] as const

export type VerificationDocumentKind = (typeof VERIFICATION_DOCUMENT_KINDS)[number]

export type VerificationDocumentStatus = 'pending' | 'ready'

export interface VerificationDocumentSummary {
  documentId: string
  kind: VerificationDocumentKind
  /** Original file name as deposited (sanitised, never a path). */
  fileName: string
  contentType: string
  sizeBytes: number
  status: VerificationDocumentStatus
  createdAt: string
  readyAt: string | null
}

export interface ListVerificationDocumentsResponse {
  documents: VerificationDocumentSummary[]
  serverTime: string
}

export interface VerificationDocumentUploadUrlRequest {
  kind: VerificationDocumentKind
  fileName: string
  sha256: string
  size: number
  contentType: string
}

export interface VerificationDocumentUploadUrlResponse {
  documentId: string
  uploadUrl: string
  objectKey: string
  expiresAt: string
}

export interface VerificationDocumentCompleteRequest {
  sha256: string
}

export interface VerificationDocumentCompleteResponse {
  document: VerificationDocumentSummary
  serverTime: string
}

export interface VerificationDocumentDownloadUrlResponse {
  downloadUrl: string
  objectKey: string
  expiresAt: string
  fileName: string
  contentType: string
}

const SHA256_HEX = /^[0-9a-f]{64}$/i
const MAX_BYTES = 8 * 1024 * 1024
const MAX_FILE_NAME_LENGTH = 180
const MAX_CONTENT_TYPE_LENGTH = 128

/** Clinical-scan types accepted for the verification desk (plaintext, not sealed envelopes). */
export const ACCEPTED_VERIFICATION_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
])

function fail<T>(field: string, code: ValidationErrorCode): ValidationResult<T> {
  return { ok: false, errors: [{ field, code }] }
}

function mediaTypeEssence(contentType: string): string {
  return contentType.split(';')[0].trim().toLowerCase()
}

export function isVerificationDocumentKind(raw: unknown): raw is VerificationDocumentKind {
  return typeof raw === 'string' && (VERIFICATION_DOCUMENT_KINDS as readonly string[]).includes(raw)
}

/**
 * Strip path segments and control characters from a deposited file name. Empty after
 * sanitising → refuse; the desk must see what the facility thought it uploaded.
 */
export function sanitizeVerificationFileName(raw: string): string | null {
  const base = raw.replace(/\\/g, '/').split('/').pop()?.trim() ?? ''
  // Strip C0 controls and DEL without a control-character class (oxlint no-control-regex).
  let cleaned = ''
  for (const ch of base) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 32 && code !== 127) cleaned += ch
  }
  cleaned = cleaned.slice(0, MAX_FILE_NAME_LENGTH)
  if (!cleaned || cleaned === '.' || cleaned === '..') return null
  return cleaned
}

export function validateVerificationDocumentUploadUrlRequest(
  raw: unknown,
): ValidationResult<VerificationDocumentUploadUrlRequest> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('body', 'validation.required')
  }
  const body = raw as Record<string, unknown>
  if (!isVerificationDocumentKind(body.kind)) return fail('kind', 'validation.unknown_value')
  if (typeof body.fileName !== 'string') return fail('fileName', 'validation.required')
  const fileName = sanitizeVerificationFileName(body.fileName)
  if (!fileName) return fail('fileName', 'validation.invalid_format')
  if (typeof body.sha256 !== 'string' || !SHA256_HEX.test(body.sha256)) {
    return fail('sha256', 'validation.invalid_format')
  }
  if (typeof body.size !== 'number' || !Number.isInteger(body.size) || body.size < 1) {
    return fail('size', 'validation.invalid_integer')
  }
  if (body.size > MAX_BYTES) return fail('size', 'validation.max_value')
  if (typeof body.contentType !== 'string' || body.contentType.length === 0) {
    return fail('contentType', 'validation.required')
  }
  if (body.contentType.length > MAX_CONTENT_TYPE_LENGTH) {
    return fail('contentType', 'validation.invalid_format')
  }
  const essence = mediaTypeEssence(body.contentType)
  if (!ACCEPTED_VERIFICATION_CONTENT_TYPES.has(essence)) {
    return fail('contentType', 'validation.invalid_format')
  }
  return {
    ok: true,
    value: {
      kind: body.kind,
      fileName,
      sha256: body.sha256.toLowerCase(),
      size: body.size,
      contentType: essence,
    },
  }
}

export function validateVerificationDocumentCompleteRequest(
  raw: unknown,
): ValidationResult<VerificationDocumentCompleteRequest> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('body', 'validation.required')
  }
  const body = raw as Record<string, unknown>
  if (typeof body.sha256 !== 'string' || !SHA256_HEX.test(body.sha256)) {
    return fail('sha256', 'validation.invalid_format')
  }
  return { ok: true, value: { sha256: body.sha256.toLowerCase() } }
}

/** Object-store prefix for one verification document (upload + verified keys). */
export function verificationDocumentPrefix(siteId: string, documentId: string): string {
  return `${siteId}/verification/${documentId}`
}

/** Every verification object of a site — what offboarding erases beside patient attachments. */
export function siteVerificationPrefix(siteId: string): string {
  return `${siteId}/verification/`
}

export function verificationDocumentUploadKey(siteId: string, documentId: string): string {
  return `${verificationDocumentPrefix(siteId, documentId)}/upload`
}

export function verificationDocumentVerifiedKey(
  siteId: string,
  documentId: string,
  sha256: string,
): string {
  return `${verificationDocumentPrefix(siteId, documentId)}/sha256-${sha256.toLowerCase()}`
}

export const MAX_VERIFICATION_DOCUMENT_BYTES = MAX_BYTES
