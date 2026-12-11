import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/sync/attachmentStorage', () => ({
  objectStorageConfigured: vi.fn(() => false),
}))

import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { SealedRecordLockedError, SealingRequiredError } from '@kenelafia/domain/errors'
import { nowIso } from '@/core/clock'
import { sha256HexBytes } from '@/core/keyvault'
import {
  addAttachment,
  AttachmentTooLargeError,
  deleteAttachment,
  EmptyAttachmentError,
  getAttachmentBlob,
  getAttachmentEnvelope,
  listEncounterAttachments,
  listImagingOrderAttachments,
  listPatientAttachments,
  MAX_ATTACHMENT_BYTES,
  storeAttachmentEnvelope,
  UnsupportedAttachmentTypeError,
} from './attachments'
import { ReadGuard } from '@/auth/readGuard'
import type { PermissionContext } from '@kenelafia/api-contract'

/** Bare Dexie here — no guard middleware installed — so tests declare their read intent explicitly. */
function openGuard(): ReadGuard {
  const g = new ReadGuard()
  g.set({ kind: 'open', reason: 'unit test on a bare Dexie: no read guard is installed' })
  return g
}

/** A signed-in reader with a given role, for the refusal oracle. */
function sessionGuard(role: PermissionContext['role']): ReadGuard {
  const g = new ReadGuard()
  g.set({ kind: 'session', ctx: { role } })
  return g
}

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string
let kp: SessionKeyProvider

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' }

const bytesOf = (s: string): ArrayBuffer => {
  const u8 = new TextEncoder().encode(s)
  return u8.buffer.slice(0, u8.byteLength)
}

beforeEach(async () => {
  db = openDb(`test-attachments-${counter++}`)
  // Repositories built with a DEK, as in production: without a key, the repository writes in
  // plaintext (repository.ts:308), so every sealed field reads back from the raw row and the suite
  // stays green on broken code.
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  await db.delete()
})

describe('addAttachment', () => {
  it('stores metadata + bytes, defaults the title to a neutral word (never the OS file name), and hashes the content', async () => {
    const bytes = bytesOf('fake-image-bytes')
    const att = await addAttachment(
      db,
      repos,
      { patientId, encounterId: 'enc-1', contentType: 'image/png', fileName: 'echo.png', bytes },
      ctx,
    )
    // The OS file name is where identities hide — it is neither the title nor kept.
    expect(att.title).toBe('Document')
    expect(JSON.stringify(att)).not.toContain('echo')
    expect(att.category).toBe('other')
    expect(att.uploadStatus).toBe('local-only')
    expect(att.size).toBe(bytes.byteLength)
    expect(att.sha256).toBe(await sha256HexBytes(bytes))

    const blob = await getAttachmentBlob(db, att.id, kp, openGuard())
    expect(blob?.type).toBe('image/png')
    expect(blob?.size).toBe(bytes.byteLength)

    expect((await listPatientAttachments(db, repos, patientId, openGuard())).map((a) => a.id)).toEqual([
      att.id,
    ])
    expect((await listEncounterAttachments(db, repos, 'enc-1', openGuard())).map((a) => a.id)).toEqual([
      att.id,
    ])
  })

  it('rejects an unsupported content type', async () => {
    await expect(
      addAttachment(db, repos, { patientId, contentType: 'text/plain', bytes: bytesOf('x') }, ctx),
    ).rejects.toBeInstanceOf(UnsupportedAttachmentTypeError)
    // No orphan blob remains.
    expect(await db.attachmentBlobs.count()).toBe(0)
  })

  it('rejects an empty file', async () => {
    await expect(
      addAttachment(
        db,
        repos,
        { patientId, contentType: 'application/pdf', bytes: new ArrayBuffer(0) },
        ctx,
      ),
    ).rejects.toBeInstanceOf(EmptyAttachmentError)
  })

  it('rejects a file above the size cap', async () => {
    const tooBig = new ArrayBuffer(MAX_ATTACHMENT_BYTES + 1)
    await expect(
      addAttachment(db, repos, { patientId, contentType: 'application/pdf', bytes: tooBig }, ctx),
    ).rejects.toBeInstanceOf(AttachmentTooLargeError)
  })

  it('is forbidden for a role without clinical:write (cashier)', async () => {
    await expect(
      addAttachment(
        db,
        repos,
        { patientId, contentType: 'image/png', bytes: bytesOf('x') },
        { ...ctx, role: 'Cashier' },
      ),
    ).rejects.toThrow(/not authorized for role/)
  })
})

describe('listImagingOrderAttachments', () => {
  it('lists encounter-scoped files when the order carries an encounterId', async () => {
    const encA = 'enc-a'
    const encB = 'enc-b'
    const png = bytesOf('png')
    const onA = await addAttachment(
      db,
      repos,
      {
        patientId,
        encounterId: encA,
        title: 'Radio A',
        category: 'imaging',
        contentType: 'image/png',
        bytes: png,
      },
      ctx,
    )
    await addAttachment(
      db,
      repos,
      {
        patientId,
        encounterId: encB,
        title: 'Radio B',
        category: 'imaging',
        contentType: 'image/png',
        bytes: png,
      },
      ctx,
    )
    const ids = (
      await listImagingOrderAttachments(db, repos, { patientId, encounterId: encA }, openGuard())
    ).map((a) => a.id)
    expect(ids).toEqual([onA.id])
  })

  it('without encounterId, lists only imaging / clinical-photo categories for the patient', async () => {
    const png = bytesOf('png')
    const xray = await addAttachment(
      db,
      repos,
      {
        patientId,
        title: 'Radio thorax',
        category: 'imaging',
        contentType: 'image/png',
        bytes: png,
      },
      ctx,
    )
    const photo = await addAttachment(
      db,
      repos,
      {
        patientId,
        title: 'Plaie',
        category: 'clinical-photo',
        contentType: 'image/png',
        bytes: png,
      },
      ctx,
    )
    await addAttachment(
      db,
      repos,
      {
        patientId,
        title: 'Courrier externe',
        category: 'other',
        contentType: 'application/pdf',
        bytes: bytesOf('pdf'),
      },
      ctx,
    )
    const ids = (await listImagingOrderAttachments(db, repos, { patientId }, openGuard())).map(
      (a) => a.id,
    )
    expect(ids.sort()).toEqual([photo.id, xray.id].sort())
  })
})

describe('deleteAttachment', () => {
  it('tombstones the metadata and purges the bytes', async () => {
    const att = await addAttachment(
      db,
      repos,
      { patientId, contentType: 'application/pdf', fileName: 'courrier.pdf', bytes: bytesOf('pdf') },
      ctx,
    )
    await deleteAttachment(db, repos, att.id, 'doublon', ctx)
    expect(await listPatientAttachments(db, repos, patientId, openGuard())).toEqual([])
    expect(await getAttachmentBlob(db, att.id, kp, openGuard())).toBeUndefined()
    // The metadata tombstone is kept for audit.
    const tomb = await db.attachments.get(att.id)
    expect(tomb?.del).toBe(1)
    expect(tomb?.deleteReason).toBe('doublon')
  })
})

describe('the call-site read guard is mandatory and fires (#348)', () => {
  /**
   * These prove the call-site assert, not the database-layer middleware (no middleware is
   * installed on this bare Dexie — see `readGuardMiddleware.test.ts`). Removing the
   * `readGuard.assert('clinical:read')` line from any of the three functions turns these red: a
   * Cashier would read the imaging bytes with no refusal at all.
   */
  async function seedForRead() {
    return addAttachment(
      db,
      repos,
      {
        patientId,
        encounterId: 'enc-r',
        contentType: 'image/png',
        fileName: 'scan.png',
        bytes: bytesOf('img'),
      },
      ctx,
    )
  }

  it('refuses a Cashier (no clinical:read) — before a single byte is read', async () => {
    const att = await seedForRead()
    const cashier = sessionGuard('Cashier')
    await expect(getAttachmentBlob(db, att.id, kp, cashier)).rejects.toThrow(/clinical:read/)
    await expect(listPatientAttachments(db, repos, patientId, cashier)).rejects.toThrow(/clinical:read/)
    await expect(listEncounterAttachments(db, repos, 'enc-r', cashier)).rejects.toThrow(/clinical:read/)
    await expect(
      listImagingOrderAttachments(db, repos, { patientId, encounterId: 'enc-r' }, cashier),
    ).rejects.toThrow(/clinical:read/)
  })

  it('allows a clinical:read holder (Physician)', async () => {
    const att = await seedForRead()
    const physician = sessionGuard('Physician')
    await expect(getAttachmentBlob(db, att.id, kp, physician)).resolves.toBeDefined()
    expect((await listPatientAttachments(db, repos, patientId, physician)).map((a) => a.id)).toContain(
      att.id,
    )
    expect((await listEncounterAttachments(db, repos, 'enc-r', physician)).map((a) => a.id)).toContain(
      att.id,
    )
  })
})

describe('client-side attachment encryption (M-2)', () => {
  it('produces an opaque ciphertext envelope that re-opens after a download round-trip', async () => {
    const secret = 'confidential-xray-pixels-and-a-name-Awa-Traore'
    const att = await addAttachment(
      db,
      repos,
      { patientId, contentType: 'application/pdf', fileName: 'xray.pdf', bytes: bytesOf(secret) },
      ctx,
    )

    const envelope = await getAttachmentEnvelope(db, att.id, kp)
    expect(envelope).toBeDefined()
    // What travels to the object store is opaque — never the plaintext, never the file name.
    const onWire = new TextDecoder().decode(envelope!.bytes)
    expect(onWire).not.toContain(secret)
    expect(onWire).not.toContain('xray')
    const parsed = JSON.parse(onWire) as { iv: string; ct: string }
    expect(typeof parsed.iv).toBe('string')
    expect(typeof parsed.ct).toBe('string')
    expect(envelope!.sha256).toHaveLength(64)
    expect(envelope!.size).toBe(envelope!.bytes.byteLength)

    // Simulate a download onto another workstation: drop the local blob, store the pulled envelope.
    await db.attachmentBlobs.delete(att.id)
    await storeAttachmentEnvelope(db, att.id, envelope!.bytes, 'application/pdf')

    // The same per-site DEK re-opens it to the exact plaintext.
    const blob = await getAttachmentBlob(db, att.id, kp, openGuard())
    expect(blob).toBeDefined()
    expect(await blob!.text()).toBe(secret)
  })

  it('refuses to emit a legacy plaintext blob as an envelope when the key is locked', async () => {
    // A blob row written in clear by an older build (addAttachment no longer writes one).
    await db.attachmentBlobs.put({
      id: 'legacy-1',
      bytes: bytesOf('plain'),
      contentType: 'application/pdf',
    })
    const locked = new SessionKeyProvider() // no DEK
    await expect(getAttachmentEnvelope(db, 'legacy-1', locked)).rejects.toThrow(SealedRecordLockedError)
  })

  it('seals the bytes with the repository key even when the caller holds none of its own', async () => {
    const att = await addAttachment(
      db,
      repos,
      { patientId, contentType: 'application/pdf', bytes: bytesOf('scan-of-Awa') },
      ctx,
    )
    const row = await db.attachmentBlobs.get(att.id)
    expect(row?.enc).toBeDefined()
    expect(row?.bytes).toBeUndefined()
  })

  it('writes nothing — not even the bytes — when no session key is available (fail closed)', async () => {
    const lockedRepos = makeRepositories(db, new SessionKeyProvider())
    const before = await db.attachmentBlobs.count()
    await expect(
      addAttachment(
        db,
        lockedRepos,
        { patientId, contentType: 'application/pdf', bytes: bytesOf('scan') },
        ctx,
      ),
    ).rejects.toBeInstanceOf(SealingRequiredError)
    expect(await db.attachmentBlobs.count()).toBe(before)
    expect(await db.attachments.count()).toBe(0)
  })

  it('rejects a downloaded object that is not a sealed envelope (fail-closed)', async () => {
    const notAnEnvelope = new TextEncoder().encode('plain text, not JSON').buffer
    await expect(
      storeAttachmentEnvelope(db, 'some-id', notAnEnvelope, 'application/pdf'),
    ).rejects.toThrow(/not a valid sealed envelope/)
  })
})
