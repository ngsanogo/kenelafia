/**
 * HTTP routes for the verification desk — mounted under `/facility` (deposit) and
 * `/platform/sites/:siteId` (review + operator deposit).
 */
import { Hono } from 'hono'
import type pg from 'pg'
import {
  validateVerificationDocumentCompleteRequest,
  validateVerificationDocumentUploadUrlRequest,
  type ListVerificationDocumentsResponse,
  type VerificationDocumentCompleteResponse,
  type VerificationDocumentDownloadUrlResponse,
  type VerificationDocumentUploadUrlResponse,
  isUuidV4,
} from '@kenelafia/api-contract'
import { getAuth, requirePermission } from '../auth/auth.js'
import { getPersonSession } from '../auth/personSessionScope.js'
import { getPlatformAuth } from '../platform/auth.js'
import { problem, validationProblem } from '../runtime/problem.js'
import {
  beginVerificationDocumentUpload,
  completeVerificationDocumentUpload,
  deletePendingVerificationDocument,
  downloadVerificationDocument,
  listVerificationDocuments,
} from './service.js'

/** Routes mounted on the facility app at `/verification-documents`. */
export function createFacilityVerificationRoutes(pool: pg.Pool): Hono {
  const routes = new Hono()

  routes.get('/', async (c) => {
    const denied = await requirePermission(c, 'verification:deposit')
    if (denied) return denied
    const auth = getAuth(c)
    const documents = await listVerificationDocuments(pool, auth.siteId)
    const body: ListVerificationDocumentsResponse = {
      documents,
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  routes.post('/upload-url', async (c) => {
    const denied = await requirePermission(c, 'verification:deposit')
    if (denied) return denied
    const auth = getAuth(c)
    const person = getPersonSession(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateVerificationDocumentUploadUrlRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await beginVerificationDocumentUpload(pool, auth.siteId, parsed.value, {
      userId: person.sub,
    })
    if (!result.ok) return problem(c, result.code)
    const body: VerificationDocumentUploadUrlResponse = {
      documentId: result.documentId,
      uploadUrl: result.uploadUrl,
      objectKey: result.objectKey,
      expiresAt: result.expiresAt,
    }
    return c.json(body)
  })

  routes.post('/:documentId/complete', async (c) => {
    const denied = await requirePermission(c, 'verification:deposit')
    if (denied) return denied
    const auth = getAuth(c)
    const documentId = c.req.param('documentId')
    if (!isUuidV4(documentId)) {
      return validationProblem(c, [{ field: 'documentId', code: 'validation.invalid_uuid_v4' }])
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateVerificationDocumentCompleteRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await completeVerificationDocumentUpload(
      pool,
      auth.siteId,
      documentId,
      parsed.value.sha256,
    )
    if (!result.ok) return problem(c, result.code)
    const body: VerificationDocumentCompleteResponse = {
      document: result.document,
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  routes.delete('/:documentId', async (c) => {
    const denied = await requirePermission(c, 'verification:deposit')
    if (denied) return denied
    const auth = getAuth(c)
    const documentId = c.req.param('documentId')
    if (!isUuidV4(documentId)) {
      return validationProblem(c, [{ field: 'documentId', code: 'validation.invalid_uuid_v4' }])
    }
    const result = await deletePendingVerificationDocument(pool, auth.siteId, documentId)
    if (!result.ok) return problem(c, result.code)
    return c.json({ ok: true, serverTime: new Date().toISOString() })
  })

  return routes
}

/**
 * Platform verification routes — full paths so `:siteId` is always on this router
 * (Hono parent params are not always merged into a nested `route()` mount).
 */
export function mountPlatformVerificationRoutes(authed: Hono, pool: pg.Pool): void {
  authed.get('/sites/:siteId/verification-documents', async (c) => {
    void getPlatformAuth(c)
    const siteId = c.req.param('siteId').trim()
    const documents = await listVerificationDocuments(pool, siteId)
    const body: ListVerificationDocumentsResponse = {
      documents,
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  authed.post('/sites/:siteId/verification-documents/upload-url', async (c) => {
    const auth = getPlatformAuth(c)
    const siteId = c.req.param('siteId').trim()
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateVerificationDocumentUploadUrlRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await beginVerificationDocumentUpload(pool, siteId, parsed.value, {
      operatorId: auth.operatorId,
    })
    if (!result.ok) return problem(c, result.code)
    const body: VerificationDocumentUploadUrlResponse = {
      documentId: result.documentId,
      uploadUrl: result.uploadUrl,
      objectKey: result.objectKey,
      expiresAt: result.expiresAt,
    }
    return c.json(body)
  })

  authed.post('/sites/:siteId/verification-documents/:documentId/complete', async (c) => {
    const auth = getPlatformAuth(c)
    const siteId = c.req.param('siteId').trim()
    const documentId = c.req.param('documentId')
    if (!isUuidV4(documentId)) {
      return validationProblem(c, [{ field: 'documentId', code: 'validation.invalid_uuid_v4' }])
    }
    const raw: unknown = await c.req.json().catch(() => undefined)
    const parsed = validateVerificationDocumentCompleteRequest(raw)
    if (!parsed.ok) return validationProblem(c, parsed.errors)
    const result = await completeVerificationDocumentUpload(
      pool,
      siteId,
      documentId,
      parsed.value.sha256,
      { operatorId: auth.operatorId },
    )
    if (!result.ok) return problem(c, result.code)
    const body: VerificationDocumentCompleteResponse = {
      document: result.document,
      serverTime: new Date().toISOString(),
    }
    return c.json(body)
  })

  authed.get('/sites/:siteId/verification-documents/:documentId/download-url', async (c) => {
    const auth = getPlatformAuth(c)
    const siteId = c.req.param('siteId').trim()
    const documentId = c.req.param('documentId')
    if (!isUuidV4(documentId)) {
      return validationProblem(c, [{ field: 'documentId', code: 'validation.invalid_uuid_v4' }])
    }
    const result = await downloadVerificationDocument(pool, siteId, documentId, {
      operatorId: auth.operatorId,
    })
    if (!result.ok) return problem(c, result.code)
    const body: VerificationDocumentDownloadUrlResponse = {
      downloadUrl: result.downloadUrl,
      objectKey: result.objectKey,
      expiresAt: result.expiresAt,
      fileName: result.fileName,
      contentType: result.contentType,
    }
    return c.json(body)
  })
}
