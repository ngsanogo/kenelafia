/**
 * Whole-facility export package (operator tooling).
 *
 * "Give me everything of this client": every entity row, the identity vault, and the attachment
 * registrations with the object listing — enough to hand a facility its data, to move it, or to
 * compare against {@link proveSitePurged} afterwards. It is the counterpart of the purge.
 *
 * ISOLATION. Every database read runs under the facility's own tenant context (`withTenant`), so
 * the forced RLS policies — not a `WHERE` clause someone could forget — keep another facility's rows
 * out. The object listing is bounded to the facility's own key prefixes.
 *
 * WHAT IS IN THE PACKAGE (NDJSON, one JSON value per line):
 *   - `entities.ndjson`     every entity row, payload decrypted (Patient rows hold the CLINICAL stub
 *                           only — the identity half is kept apart on purpose);
 *   - `identity.ndjson`     the identity vault, decrypted, keyed by patient id; rejoin on that id;
 *   - `attachments.ndjson`  `attachment_objects` registrations, then one line per stored object:
 *                           its key, size, SHA-256 and the file that holds its bytes;
 *   - `objects/`            the bytes of every stored object, as stored: an attachment is sealed by
 *                           the facility's workstations, so it opens with the facility's key, which
 *                           the server never holds;
 *   - `keyvault.ndjson`     the facility's key vault as stored (one line, none if it has no vault):
 *                           that key wrapped under each member's password, so a member can still
 *                           open the objects once this instance is gone;
 *   - `manifest.json`       counts, per-file SHA-256, unreadable rows, `complete`.
 *
 * FAIL-CLOSED. A row that cannot be decrypted, an object store that cannot be listed while
 * attachments exist, an object that cannot be read, or one whose bytes no longer hash to the digest
 * registered for it, makes `complete` false — never a package presented as whole when it is not.
 *
 * The files hold patient data in clear. They are written mode 0600 into a directory created 0700 and
 * must be handled as the record itself; nothing here logs a patient value.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { siteAttachmentsPrefix, siteVerificationPrefix } from '@kenelafia/api-contract'
import { requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { withTenant, withTransaction } from '../db/db.js'
import { pagePatientIdentities } from '../crypto/identityVault.js'
import { errorName, log } from '../runtime/observability.js'
import { writePlatformAudit } from '../platform/audit.js'
import { decryptPayload } from '../crypto/payloadCrypto.js'
import { objectStorageEnabled } from '../storage/config.js'
import { listAttachmentObjectsUnder, readAttachmentObject } from '../storage/s3.js'

const PAGE = 500
/** `/2`: the package carries the objects' bytes under `objects/` (`/1` listed them only). */
const SITE_EXPORT_FORMAT = 'kenelafia-site-export/2'
/**
 * The largest object copied. Each is held in memory once while it is written; an attachment is at
 * most 8 MiB once sealed, so anything this large is not one the product wrote.
 */
const EXPORT_OBJECT_MAX_BYTES = 64 * 1024 * 1024

interface FileDigest {
  sha256: string
  bytes: number
  lines: number
}

export interface SiteExportManifest {
  format: typeof SITE_EXPORT_FORMAT
  siteId: string
  exportedAt: string
  counts: {
    entities: number
    identities: number
    attachmentRows: number
    attachmentObjects: number
    /** Bytes copied under `objects/`. */
    attachmentBytes: number
  }
  /** `objects`: stored objects not copied, or copied with bytes that do not match their digest. */
  unreadable: { entities: number; identities: number; objects: number }
  /** `ok`, `disabled` (no object store configured) or the failure reason of the listing. */
  attachmentListing: string
  complete: boolean
  files: Record<string, FileDigest>
}

/** Append-only NDJSON file that hashes what it writes. */
async function ndjsonFile(path: string): Promise<{
  write: (value: unknown) => Promise<void>
  close: () => Promise<FileDigest>
}> {
  const handle = await open(path, 'wx', 0o600)
  const hash = createHash('sha256')
  let bytes = 0
  let lines = 0
  return {
    write: async (value) => {
      const line = `${JSON.stringify(value)}\n`
      hash.update(line)
      bytes += Buffer.byteLength(line)
      lines++
      await handle.write(line)
    },
    close: async () => {
      await handle.close()
      return { sha256: hash.digest('hex'), bytes, lines }
    },
  }
}

type ObjectCopy =
  | {
      copied: true
      file: string
      sha256: string
      /** Present when the object is registered: whether its bytes still hash to that digest. */
      matchesRegistration?: boolean
    }
  | { copied: false; reason: string }

/**
 * Copies one stored object, as stored, into `objects/<n>`, and hashes it. Bounded by the size the
 * listing gave (a larger body is refused by the read) and by {@link EXPORT_OBJECT_MAX_BYTES}; the
 * read itself carries the store's deadline.
 */
async function copyObject(
  outDir: string,
  n: number,
  object: { key: string; sizeBytes: number },
  registeredSha256: string | undefined,
): Promise<ObjectCopy> {
  if (object.sizeBytes > EXPORT_OBJECT_MAX_BYTES) return { copied: false, reason: 'too_large' }
  const read = await readAttachmentObject(object.key, object.sizeBytes)
  if (!read.ok) return { copied: false, reason: read.reason }
  const file = `objects/${String(n).padStart(6, '0')}`
  await writeFile(join(outDir, file), read.bytes, { mode: 0o600, flag: 'wx' })
  const sha256 = createHash('sha256').update(read.bytes).digest('hex')
  return registeredSha256 === undefined
    ? { copied: true, file, sha256 }
    : { copied: true, file, sha256, matchesRegistration: sha256 === registeredSha256 }
}

interface EntityRow {
  entity_type: string
  id: string
  payload: Record<string, unknown>
  version: number
  updated_at_hlc: string
  deleted_at: Date | null
  purged_at: Date | null
}

/**
 * Write the export package of one facility into `outDir` (created, must be empty or absent).
 * Journals `site.export` in the platform audit log with the counts — never the content.
 */
export async function exportSitePackage(
  pool: pg.Pool,
  siteId: string,
  outDir: string,
  opts: { operatorId?: string | null } = {},
): Promise<SiteExportManifest> {
  const site = await pool.query('SELECT 1 FROM sites WHERE id = $1', [siteId])
  if (site.rowCount === 0) throw new Error('site not found')
  await mkdir(outDir, { recursive: true, mode: 0o700 })
  if ((await readdir(outDir)).length > 0) {
    throw new Error('refusing to export into a non-empty directory')
  }

  const keyring = requirePayloadKeyring()
  const identityKeyring = requireIdentityKeyring()
  const files: Record<string, FileDigest> = {}
  const unreadable = { entities: 0, identities: 0, objects: 0 }
  const counts = {
    entities: 0,
    identities: 0,
    attachmentRows: 0,
    attachmentObjects: 0,
    attachmentBytes: 0,
  }

  // --- entities (clinical halves) -------------------------------------------------------------
  const entitiesOut = await ndjsonFile(join(outDir, 'entities.ndjson'))
  let after: { entityType: string; id: string } | null = null
  for (;;) {
    const page: EntityRow[] = await withTenant(pool, siteId, async (client) => {
      const res = await client.query<EntityRow>(
        `SELECT entity_type, id, payload, version, updated_at_hlc, deleted_at, purged_at
           FROM entities
          WHERE site_id = $1
            AND ($2::text IS NULL OR (entity_type, id) > ($2::text, $3::uuid))
          ORDER BY entity_type, id LIMIT ${PAGE}`,
        [siteId, after?.entityType ?? null, after?.id ?? null],
      )
      return res.rows
    })
    if (page.length === 0) break
    for (const row of page) {
      try {
        await entitiesOut.write({
          entityType: row.entity_type,
          id: row.id,
          version: row.version,
          updatedAtHlc: row.updated_at_hlc,
          deletedAt: row.deleted_at,
          purgedAt: row.purged_at,
          payload: decryptPayload(keyring, siteId, row.payload),
        })
        counts.entities++
      } catch (err) {
        unreadable.entities++
        log('warn', 'site_export_entity_unreadable', { error: errorName(err) })
      }
    }
    const last = page[page.length - 1]
    if (!last) break
    after = { entityType: last.entity_type, id: last.id }
  }
  files['entities.ndjson'] = await entitiesOut.close()

  // --- identity vault -------------------------------------------------------------------------
  const identityOut = await ndjsonFile(join(outDir, 'identity.ndjson'))
  let afterPatient: string | null = null
  for (;;) {
    let page: { patientId: string; identity: Record<string, unknown> }[]
    try {
      page = await withTenant(pool, siteId, (client) =>
        pagePatientIdentities(client, siteId, afterPatient, PAGE, identityKeyring),
      )
    } catch (err) {
      // A page that cannot be decrypted is not skipped silently: the walk stops and says so.
      unreadable.identities++
      log('warn', 'site_export_identity_page_unreadable', { error: errorName(err) })
      break
    }
    if (page.length === 0) break
    for (const row of page) {
      await identityOut.write({ patientId: row.patientId, identity: row.identity })
      counts.identities++
    }
    afterPatient = page[page.length - 1]?.patientId ?? null
    if (afterPatient === null) break
  }
  files['identity.ndjson'] = await identityOut.close()

  // --- facility key vault (wraps only; the server never opens them) ---------------------------
  const vaultOut = await ndjsonFile(join(outDir, 'keyvault.ndjson'))
  const vault = await withTenant(pool, siteId, async (client) => {
    const res = await client.query<{ vault: unknown; version: number }>(
      'SELECT vault, version FROM facility_key_vaults WHERE site_id = $1',
      [siteId],
    )
    return res.rows[0]
  })
  if (vault) await vaultOut.write({ version: vault.version, vault: vault.vault })
  files['keyvault.ndjson'] = await vaultOut.close()

  // --- attachment registrations + object listing ----------------------------------------------
  const attachmentsOut = await ndjsonFile(join(outDir, 'attachments.ndjson'))
  const rows = await withTenant(pool, siteId, async (client) => {
    const res = await client.query<{
      attachment_id: string
      object_key: string
      sha256: string
      size_bytes: string
      content_type: string
      status: string
      uploaded_at: Date | null
    }>(
      `SELECT attachment_id, object_key, sha256, size_bytes::text, content_type, status, uploaded_at
         FROM attachment_objects WHERE site_id = $1 ORDER BY attachment_id`,
      [siteId],
    )
    return res.rows
  })
  const registered = new Map(rows.map((row) => [row.object_key, row.sha256]))
  for (const row of rows) {
    await attachmentsOut.write({
      kind: 'row',
      attachmentId: row.attachment_id,
      objectKey: row.object_key,
      sha256: row.sha256,
      sizeBytes: Number(row.size_bytes),
      contentType: row.content_type,
      status: row.status,
      uploadedAt: row.uploaded_at,
    })
    counts.attachmentRows++
  }
  let attachmentListing = 'disabled'
  if (objectStorageEnabled()) {
    const attachments = await listAttachmentObjectsUnder(siteAttachmentsPrefix(siteId))
    const verification = await listAttachmentObjectsUnder(siteVerificationPrefix(siteId))
    if (attachments.ok && verification.ok) {
      attachmentListing = 'ok'
      const objects = [...attachments.objects, ...verification.objects]
      if (objects.length > 0) await mkdir(join(outDir, 'objects'), { mode: 0o700 })
      for (const o of objects) {
        counts.attachmentObjects++
        const copy = await copyObject(outDir, counts.attachmentObjects, o, registered.get(o.key))
        await attachmentsOut.write({ kind: 'object', key: o.key, sizeBytes: o.sizeBytes, ...copy })
        if (copy.copied) counts.attachmentBytes += o.sizeBytes
        if (!copy.copied || copy.matchesRegistration === false) {
          unreadable.objects++
          log('warn', 'site_export_object_unreadable', {
            reason: copy.copied ? 'digest_mismatch' : copy.reason,
          })
        }
      }
    } else {
      attachmentListing = !attachments.ok
        ? attachments.reason
        : !verification.ok
          ? verification.reason
          : 'unknown'
    }
  }
  files['attachments.ndjson'] = await attachmentsOut.close()

  // A store that was not listed is incomplete only when something was registered against it.
  const listingGap = attachmentListing !== 'ok' && counts.attachmentRows > 0
  const manifest: SiteExportManifest = {
    format: SITE_EXPORT_FORMAT,
    siteId,
    exportedAt: new Date().toISOString(),
    counts,
    unreadable,
    attachmentListing,
    complete:
      unreadable.entities === 0 &&
      unreadable.identities === 0 &&
      unreadable.objects === 0 &&
      !listingGap,
    files,
  }
  await writeFile(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
    flag: 'wx',
  })
  await withTransaction(pool, (client) =>
    writePlatformAudit(client, opts.operatorId ?? null, 'site.export', siteId, {
      exportId: randomUUID(),
      counts,
      complete: manifest.complete,
    }),
  )
  log('info', 'site_exported', { site: siteId, ...counts, complete: manifest.complete })
  return manifest
}
