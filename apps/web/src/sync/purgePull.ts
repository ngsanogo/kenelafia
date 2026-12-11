import type { KenelafiaDB } from '@/repo/db/schema'
import { ENTITY_TABLE } from '@/repo/db/schema'
import { TABLE_READ_PERMISSION } from '@/repo/db/readGuardMiddleware'
import type { ReadGuard, ReadScope } from '@/auth/readGuard'
import { SINGLETON, type SyncPullSingleton } from '@kenelafia/domain/identity'
import { isSyncableEntityKind, type PurgeFeedEntry, type PurgeFeedPage } from '@kenelafia/api-contract'
import { createSyncFetch, SyncHttpError, type SyncClientOptions } from './config'

/**
 * Erasure feed — the order to forget, travelling from the server to every workstation.
 *
 * Why this is not part of the entity pull: a server-side purge deliberately does not move
 * `updated_at_hlc`, and the entity pull is a strictly increasing cursor over that value, so a
 * purged record would never be offered again. In an offline-first product IndexedDB is where the
 * data actually lives, so without this feed a right-to-erasure record would stay decryptable on
 * every other workstation, with no command, resync or reinstall to remove it.
 *
 * Why it is not merged either: bumping the HLC would make an erasure a candidate in last-write-wins,
 * competing with a concurrent edit and losing to a newer one. A right to erasure is an
 * administrative order, not a party to a merge, so the record is deleted outright here — not
 * soft-deleted, not merged, not conditional on the local HLC.
 *
 * Nothing is pushed back: this deletion is the server telling us what it already did, and writing
 * it to the change log would send the erasure back as a client change and park it in review against
 * the very `purged_at` guard that refuses resurrections.
 */

/** One erased entity as the server reports it — the contract's wire shape. */
export type PurgeEntry = PurgeFeedEntry

export interface PurgeReport {
  /** Rows actually removed from this workstation. */
  deleted: number
  /** Entries whose row was already gone — normal, and the common case on replay. */
  absent: number
  /** Entries naming a kind this build does not replicate; counted, never silently dropped. */
  unknownKind: number
  /** Cursor after the run, persisted. */
  cursor: number
}

export async function readPurgeCursor(db: KenelafiaDB): Promise<number> {
  const rec = (await db.singletons.get(SINGLETON.syncPull)) as SyncPullSingleton | undefined
  return rec?.purgeSeq ?? 0
}

async function writePurgeCursor(db: KenelafiaDB, seq: number): Promise<void> {
  await db.transaction('rw', 'singletons', async () => {
    const existing = (await db.singletons.get(SINGLETON.syncPull)) as SyncPullSingleton | undefined
    // Monotonic: a late or replayed page must never rewind the cursor and re-run a whole sweep.
    if (existing?.purgeSeq != null && existing.purgeSeq >= seq) return
    const next: SyncPullSingleton = {
      ...existing,
      key: SINGLETON.syncPull,
      cursors: existing?.cursors ?? {},
      purgeSeq: seq,
    }
    if (existing) await db.singletons.put(next)
    else await db.singletons.add(next)
  })
}

/** Fetch one page of the erasure feed. */
async function fetchPurges(
  opts: SyncClientOptions & { since?: number; limit?: number } = {},
): Promise<{ purges: PurgeEntry[]; nextSince?: number }> {
  const syncFetch = createSyncFetch(opts)
  const params = new URLSearchParams()
  if (opts.since != null) params.set('since', String(opts.since))
  if (opts.limit) params.set('limit', String(opts.limit))
  const qs = params.size > 0 ? `?${params.toString()}` : ''
  const res = await syncFetch(`/api/v1/sync/purges${qs}`)
  if (!res.ok) throw new SyncHttpError(res.status, 'fetch_purges_failed')
  // Partial: a body from an older or misbehaving server may lack either field.
  const body = (await res.json()) as Partial<PurgeFeedPage>
  return { purges: Array.isArray(body.purges) ? body.purges : [], nextSince: body.nextSince }
}

/**
 * Whether an erased row is here is the synchronisation's question, not the person's: the feed
 * names rows of every kind, so it must run under its own permission scope rather than the
 * signed-in role's.
 */
function purgeScopeFor(table: string): Extract<ReadScope, { kind: 'system' }> {
  const permission = TABLE_READ_PERMISSION[table]
  return {
    kind: 'system',
    reason: 'sync: apply the erasure feed to the rows it names',
    permits: permission ? [permission] : [],
  }
}

/**
 * Apply the erasure feed to this workstation: hard-delete each named row, and the attachment bytes
 * with it.
 *
 * Runs to exhaustion, following `nextSince` — a partial application would leave exactly the records
 * the subject asked to have removed. The cursor advances only after a page has been applied, so an
 * interrupted run replays that page instead of skipping it (deleting twice is free; skipping is not).
 */
export async function pullPurges(
  db: KenelafiaDB,
  opts: SyncClientOptions & { readGuard?: ReadGuard } = {},
): Promise<PurgeReport> {
  let cursor = await readPurgeCursor(db)
  let deleted = 0
  let absent = 0
  let unknownKind = 0

  for (;;) {
    const page = await fetchPurges({ ...opts, since: cursor })
    if (page.purges.length === 0) break

    for (const entry of page.purges) {
      if (!isSyncableEntityKind(entry.entityType)) {
        // Not "nothing to do": it means this build and the server disagree about what replicates,
        // and a record we cannot name is a record we cannot erase.
        unknownKind++
        continue
      }
      const table = ENTITY_TABLE[entry.entityType]
      const read = () => db.table(table).get(entry.entityId)
      const row: unknown = await (opts.readGuard
        ? opts.readGuard.runAsSystem(purgeScopeFor(table), read)
        : read())
      const existed = row != null
      await db.table(table).delete(entry.entityId)
      if (entry.entityType === 'Attachment') {
        // The bytes live outside the entity row and would otherwise survive it.
        await db.attachmentBlobs.delete(entry.entityId)
      }
      if (existed) deleted++
      else absent++
    }

    const last = page.purges[page.purges.length - 1]
    cursor = last.seq
    await writePurgeCursor(db, cursor)
    if (page.nextSince == null) break
  }

  return { deleted, absent, unknownKind, cursor }
}
