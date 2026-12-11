/**
 * Service paths with storage disabled (`openTestPool`) plus row lifecycle without bytes.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { withTenant } from '../db/db.js'
import { openTestPool } from '../sync/testHelpers.js'
import {
  beginVerificationDocumentUpload,
  completeVerificationDocumentUpload,
  countReadyVerificationDocuments,
  deletePendingVerificationDocument,
  downloadVerificationDocument,
  listVerificationDocuments,
} from './service.js'

let pool: pg.Pool

beforeAll(async () => {
  pool = await openTestPool()
})

afterAll(async () => {
  await pool.end()
})

/** A facility of its own, either verified by an operator or still waiting for it. */
async function newFacility(verification: 'verified' | 'unverified'): Promise<string> {
  const siteId = `verif-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO sites (id, name, code_prefix, verified_at)
     VALUES ($1, 'Verification desk', 'VRF', CASE WHEN $2::boolean THEN now() END)`,
    [siteId, verification === 'verified'],
  )
  return siteId
}

/** A document a facility member deposited: `pending` until its bytes are confirmed, then `ready`. */
async function depositDocument(
  siteId: string,
  status: 'pending' | 'ready',
  fileName = `${status}.pdf`,
): Promise<string> {
  const documentId = randomUUID()
  const sha256 = 'b'.repeat(64)
  await withTenant(pool, siteId, (client) =>
    client.query(
      `INSERT INTO site_verification_documents
         (id, site_id, kind, file_name, content_type, size_bytes, sha256, object_key, status,
          uploaded_by_user_id, ready_at)
       VALUES ($1, $2, 'practice_authorization', $3, 'application/pdf', 12, $4, $5, $6::text, $7,
               CASE WHEN $6::text = 'ready' THEN now() END)`,
      [
        documentId,
        siteId,
        fileName,
        sha256,
        `${siteId}/verification/${documentId}/sha256-${sha256}`,
        status,
        randomUUID(),
      ],
    ),
  )
  return documentId
}

function uploadRequest(fileName: string) {
  return {
    kind: 'practice_authorization' as const,
    fileName,
    contentType: 'application/pdf',
    size: 10,
    sha256: 'c'.repeat(64),
  }
}

describe('verification document service', () => {
  it('lists nothing and counts no ready document for a facility that deposited none', async () => {
    const siteId = await newFacility('unverified')

    const listed = await listVerificationDocuments(pool, siteId)
    const ready = await countReadyVerificationDocuments(pool, siteId)

    expect(listed).toEqual([])
    expect(ready).toBe(0)
  })

  it('lists every document of the facility and counts only the ready ones', async () => {
    const siteId = await newFacility('unverified')
    const readyId = await depositDocument(siteId, 'ready', 'ok.pdf')
    const pendingId = await depositDocument(siteId, 'pending', 'pending.pdf')

    const listed = await listVerificationDocuments(pool, siteId)
    const ready = await countReadyVerificationDocuments(pool, siteId)

    expect(listed).toMatchObject([
      { documentId: readyId, kind: 'practice_authorization', status: 'ready', fileName: 'ok.pdf' },
      { documentId: pendingId, status: 'pending', fileName: 'pending.pdf' },
    ])
    expect(ready).toBe(1)
  })

  it.each([
    {
      act: 'starting an upload',
      attempt: (siteId: string) =>
        beginVerificationDocumentUpload(pool, siteId, uploadRequest('x.pdf'), {
          userId: randomUUID(),
        }),
    },
    {
      act: 'completing an upload',
      attempt: (siteId: string) =>
        completeVerificationDocumentUpload(pool, siteId, randomUUID(), 'c'.repeat(64)),
    },
    {
      act: 'downloading a document',
      attempt: (siteId: string) =>
        downloadVerificationDocument(pool, siteId, randomUUID(), { operatorId: randomUUID() }),
    },
  ])('refuses $act while object storage is off', async ({ attempt }) => {
    const siteId = await newFacility('unverified')

    const result = await attempt(siteId)

    expect(result).toEqual({ ok: false, code: 'storage.disabled' })
  })

  it('checks the storage gate before the verification gate when a verified facility starts an upload', async () => {
    const siteId = await newFacility('verified')

    const result = await beginVerificationDocumentUpload(pool, siteId, uploadRequest('late.pdf'), {
      userId: randomUUID(),
    })

    expect(result).toEqual({ ok: false, code: 'storage.disabled' })
  })

  it('deletes a pending document of a facility not yet verified', async () => {
    const siteId = await newFacility('unverified')
    const pendingId = await depositDocument(siteId, 'pending')

    const result = await deletePendingVerificationDocument(pool, siteId, pendingId)
    const remaining = await listVerificationDocuments(pool, siteId)

    expect(result).toEqual({ ok: true })
    expect(remaining).toEqual([])
  })

  it('refuses to delete a pending document a second time', async () => {
    const siteId = await newFacility('unverified')
    const pendingId = await depositDocument(siteId, 'pending')
    await deletePendingVerificationDocument(pool, siteId, pendingId)

    const again = await deletePendingVerificationDocument(pool, siteId, pendingId)

    expect(again).toEqual({ ok: false, code: 'verification.not_found' })
  })

  it('refuses to delete a ready document, and keeps it', async () => {
    const siteId = await newFacility('unverified')
    const readyId = await depositDocument(siteId, 'ready')

    const result = await deletePendingVerificationDocument(pool, siteId, readyId)
    const remaining = await listVerificationDocuments(pool, siteId)

    expect(result).toEqual({ ok: false, code: 'verification.not_found' })
    expect(remaining).toMatchObject([{ documentId: readyId, status: 'ready' }])
  })

  it('refuses to delete a pending document once the facility is verified, and keeps it', async () => {
    const siteId = await newFacility('verified')
    const pendingId = await depositDocument(siteId, 'pending')

    const result = await deletePendingVerificationDocument(pool, siteId, pendingId)
    const remaining = await listVerificationDocuments(pool, siteId)

    expect(result).toEqual({ ok: false, code: 'verification.already_verified' })
    expect(remaining).toMatchObject([{ documentId: pendingId, status: 'pending' }])
  })

  it('refuses to delete a document of an unknown facility', async () => {
    const result = await deletePendingVerificationDocument(pool, 'no-such-site', randomUUID())

    expect(result).toEqual({ ok: false, code: 'site.not_found' })
  })
})
