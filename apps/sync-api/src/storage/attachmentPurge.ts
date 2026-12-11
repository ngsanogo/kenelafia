import type pg from 'pg'
import { withTenant } from '../db/db.js'
import { mapWithConcurrency } from '../db/concurrency.js'
import { objectStorageEnabled } from './config.js'
import { attachmentObjectPrefix } from '@kenelafia/api-contract'
import { deleteAttachmentObjectsUnder, type S3FailureReason } from './s3.js'
import { log } from '../runtime/observability.js'

/** Bounded concurrency for object deletes during purge (matches client hydrate pools). */
export const ATTACHMENT_PURGE_CONCURRENCY = 8

export interface AttachmentObjectPurgeCounts {
  /** Bytes deleted from the object store AND their `attachment_objects` row removed. */
  purged: number
  /** Store refused delete; row kept for retry. */
  failed: number
  /** Store unusable; no delete attempted — counts as incomplete like `failed`. */
  unreachable: number
}

/** Injectable store for tests; production uses `REAL_DEPS`. */
export interface AttachmentPurgeDeps {
  storeEnabled: () => boolean
  /** Delete all objects under the attachment prefix (upload + verified + orphans). */
  deleteAttachmentObjects: (
    prefix: string,
  ) => Promise<{ ok: true } | { ok: false; reason: S3FailureReason }>
}

const REAL_DEPS: AttachmentPurgeDeps = {
  storeEnabled: objectStorageEnabled,
  deleteAttachmentObjects: deleteAttachmentObjectsUnder,
}

/**
 * Purge attachment objects and batch-delete `attachment_objects` rows (push tombstones and Art. 17
 * erasure). Bounded concurrent deletes; one SQL delete for successes.
 */
export async function purgeAttachmentObjectsForSite(
  pool: pg.Pool,
  siteId: string,
  attachmentIds: readonly string[],
  deps: AttachmentPurgeDeps = REAL_DEPS,
  concurrency: number = ATTACHMENT_PURGE_CONCURRENCY,
): Promise<AttachmentObjectPurgeCounts> {
  if (attachmentIds.length === 0) return { purged: 0, failed: 0, unreachable: 0 }
  if (!deps.storeEnabled()) {
    // Fail-closed: unreachable counts so erasure `ok` is false, not silent skip.
    return { purged: 0, failed: 0, unreachable: attachmentIds.length }
  }
  const outcomes = await mapWithConcurrency(attachmentIds, concurrency, async (attachmentId) => {
    // Deleter returns outcomes; fan-out completes so every attachment is counted.
    const outcome = await deps.deleteAttachmentObjects(attachmentObjectPrefix(siteId, attachmentId))
    return { attachmentId, outcome }
  })
  const survivors = outcomes.filter((o) => o.outcome.ok).map((o) => o.attachmentId)
  const failed = attachmentIds.length - survivors.length
  if (failed > 0) {
    // Aggregate failure reasons for ops; never log keys or clinical content.
    const byReason: Partial<Record<S3FailureReason, number>> = {}
    for (const { outcome } of outcomes) {
      if (outcome.ok) continue
      byReason[outcome.reason] = (byReason[outcome.reason] ?? 0) + 1
    }
    log('warn', 'attachment_object_purge_incomplete', { failed, ...byReason })
  }
  if (survivors.length > 0) {
    // One batch delete for purged ids; failed ids keep rows as retry markers.
    await withTenant(pool, siteId, (client) =>
      client.query(
        'DELETE FROM attachment_objects WHERE site_id = $1 AND attachment_id = ANY($2::uuid[])',
        [siteId, survivors],
      ),
    )
  }
  return { purged: survivors.length, failed, unreachable: 0 }
}
