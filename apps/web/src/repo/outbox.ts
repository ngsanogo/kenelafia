import type { KenelafiaDB } from '@/repo/db/schema'
import type { SyncState } from '@kenelafia/api-contract'
import { isSyncableEntityKind } from '@kenelafia/api-contract'

/**
 * Outbox — power-cut recovery and change-log observability.
 *
 * An item checked out for sending (`in-flight`) when the device loses power must be
 * requeued (`pending`) at boot, or it stays stuck or is wrongly treated as sent.
 */

export interface RecoveryReport {
  /** Items moved from `in-flight` back to `pending` (interrupted send). */
  requeued: number
  /** Change-log breakdown by outbox state (observability). */
  counts: Record<SyncState, number>
  /** Dead-letter items requiring human review. */
  review: number
}

const SYNC_STATES: readonly SyncState[] = ['pending', 'in-flight', 'acked', 'error', 'review']

/**
 * Requeues `in-flight` items (send interrupted by a power cut) and returns journal state.
 * Run at boot, before opening the UI. Idempotent: running it again changes nothing further.
 */
export async function recoverOutbox(db: KenelafiaDB): Promise<RecoveryReport> {
  const requeued = await db.transaction('rw', 'changeLog', async () => {
    const stuck = await db.changeLog.where('syncState').equals('in-flight').toArray()
    for (const entry of stuck) {
      if (entry.seq == null) continue
      await db.changeLog.update(entry.seq, {
        syncState: 'pending' satisfies SyncState,
        nextAttemptAt: undefined,
      })
    }
    return stuck.length
  })

  const counts = {} as Record<SyncState, number>
  for (const state of SYNC_STATES) {
    counts[state] = await db.changeLog.where('syncState').equals(state).count()
  }
  return { requeued, counts, review: counts.review }
}

/** Items still to push (pending + error), syncable kinds only — drives the header badge. */
export async function pendingSyncCount(db: KenelafiaDB): Promise<number> {
  // Reads only `entityType` per entry: loading full payloads here would be wasted work on a
  // backlog that is largest exactly when the device is already struggling.
  let count = 0
  await db.changeLog
    .where('syncState')
    .anyOf(['pending', 'error'])
    .each((entry) => {
      if (isSyncableEntityKind(entry.entityType)) count++
    })
  return count
}

/** Items in dead-letter state (client-side), syncable kinds only — drives the review badge. */
export async function reviewSyncCount(db: KenelafiaDB): Promise<number> {
  const review = await db.changeLog.where('syncState').equals('review').toArray()
  return review.filter((e) => isSyncableEntityKind(e.entityType)).length
}

/**
 * Settles a dead-letter entry the server is done with (review → acked): either it was dismissed,
 * or a requeue replayed it successfully server-side.
 *
 * There is deliberately no "review → pending" counterpart: the server dedups on `changeId`, so a
 * re-push would come back `duplicate` and be acked without being applied, silently dropping the
 * change. Replaying is the server's job (`POST /review/:id/requeue`).
 *
 * Returns false when this device holds no copy of the change — normal, since the review queue is
 * shared across the site and another device may have produced it.
 */
export async function acknowledgeReviewItem(db: KenelafiaDB, changeId: string): Promise<boolean> {
  const entry = await db.changeLog.where('changeId').equals(changeId).first()
  if (entry?.seq == null || entry.syncState !== 'review') return false
  await db.changeLog.update(entry.seq, {
    syncState: 'acked' satisfies SyncState,
    nextAttemptAt: undefined,
    errorHash: undefined,
  })
  return true
}
