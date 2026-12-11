import type { KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type SyncPullSingleton } from '@kenelafia/domain/identity'
import type { EntityKind } from '@kenelafia/api-contract'
import { hlcNewer, isAdoptableWireHlc } from '@kenelafia/api-contract'

/** SSOT incremental pull cursors on the workstation. */
export async function readPullCursor(
  db: KenelafiaDB,
  entityType: EntityKind,
): Promise<string | undefined> {
  const rec = (await db.singletons.get(SINGLETON.syncPull)) as SyncPullSingleton | undefined
  return rec?.cursors[entityType]
}

/**
 * Reads the whole pull-cursor singleton in one round trip — every per-type HLC cursor plus the
 * numeric erasure-feed cursor.
 *
 * `pullAll` compares these against the server's changed-types summary to decide which kinds (and
 * whether the purge feed) actually need pulling; doing it as one `singletons.get` avoids 27
 * separate `readPullCursor` reads before a cycle that may pull nothing.
 */
export async function readSyncPullState(db: KenelafiaDB): Promise<{
  cursors: Partial<Record<string, string>>
  seqCursors: Partial<Record<string, number>>
  purgeSeq: number
}> {
  const rec = (await db.singletons.get(SINGLETON.syncPull)) as SyncPullSingleton | undefined
  return {
    cursors: rec?.cursors ?? {},
    seqCursors: rec?.seqCursors ?? {},
    purgeSeq: rec?.purgeSeq ?? 0,
  }
}

/** The last change number received for this type; 0 before the first numbered pull. */
export async function readSeqCursor(db: KenelafiaDB, entityType: EntityKind): Promise<number> {
  return (await readSyncPullState(db)).seqCursors[entityType] ?? 0
}

/** Moves the change-number cursor forward, never back (idempotent, replay-safe). */
export async function advanceSeqCursor(
  db: KenelafiaDB,
  entityType: EntityKind,
  seq: number,
): Promise<void> {
  await db.transaction('rw', 'singletons', async () => {
    const existing = (await db.singletons.get(SINGLETON.syncPull)) as SyncPullSingleton | undefined
    if (seq <= (existing?.seqCursors?.[entityType] ?? 0)) return
    await db.singletons.put({
      cursors: {},
      ...existing,
      key: SINGLETON.syncPull,
      seqCursors: { ...existing?.seqCursors, [entityType]: seq },
    } satisfies SyncPullSingleton)
  })
}

/** Forgets every change-number cursor: the server's numbers are lower than what we had received. */
export async function clearSeqCursors(db: KenelafiaDB): Promise<void> {
  await db.transaction('rw', 'singletons', async () => {
    const existing = (await db.singletons.get(SINGLETON.syncPull)) as SyncPullSingleton | undefined
    if (existing) await db.singletons.put({ ...existing, seqCursors: {} })
  })
}

/** Advances the cursor if the incoming HLC is newer (idempotent, replay-safe). */
export async function advancePullCursor(
  db: KenelafiaDB,
  entityType: EntityKind,
  incomingHlc: string,
): Promise<void> {
  if (!incomingHlc) return
  await db.transaction('rw', 'singletons', async () => {
    const existing = (await db.singletons.get(SINGLETON.syncPull)) as SyncPullSingleton | undefined
    const current = existing?.cursors[entityType]
    if (current && !hlcNewer(incomingHlc, current)) return
    const next: SyncPullSingleton = {
      ...existing,
      key: SINGLETON.syncPull,
      cursors: { ...(existing?.cursors ?? {}), [entityType]: incomingHlc },
    }
    if (existing) await db.singletons.put(next)
    else await db.singletons.add(next)
  })
}

/**
 * Updates the cursor with the max HLC from a batch of received entities.
 *
 * Defence in depth: an HLC the server should have parked can still reach this row from a database
 * predating that guard, or a compromised server. Adopting it would be catastrophic, since the
 * cursor is a strict `> sinceHlc` watermark and a single poisoned stamp above every legitimate one
 * would silently freeze all further pulls of this type. A non-adoptable HLC is therefore dropped
 * from the max — the row is still re-delivered next cycle instead of skipped — while the cursor
 * keeps advancing over the legitimate rows of the page.
 */
export async function advancePullCursorFromEntities(
  db: KenelafiaDB,
  entityType: EntityKind,
  entities: readonly { updatedAtHlc: string }[],
  nowMillis: number,
): Promise<void> {
  let max: string | undefined
  for (const e of entities) {
    if (!isAdoptableWireHlc(e.updatedAtHlc, nowMillis)) continue
    if (!max || hlcNewer(e.updatedAtHlc, max)) max = e.updatedAtHlc
  }
  if (max) await advancePullCursor(db, entityType, max)
}

/** Clears all cursors (diagnostics / token reset). */
export async function clearPullCursors(db: KenelafiaDB): Promise<void> {
  await db.singletons.delete(SINGLETON.syncPull)
}
