import type { Table } from 'dexie'
import type { KenelafiaDB } from '@/repo/db/schema'
import type { SyncMeta } from '@kenelafia/domain/syncMeta'
import { type ChangeLogEntry } from '@kenelafia/domain/changelog'
import { flowCategoryOf } from '@kenelafia/domain/changelog'
import { SINGLETON, type HlcSingleton } from '@kenelafia/domain/identity'
import { HLC_ZERO, hlcSend, hlcToString } from '@/core/hlc'
import { newUuid } from '@/core/ids'
import { nowMillis } from '@/core/clock'
import { DurabilityAssertionError } from '@kenelafia/domain/errors'
import type { WriteOp } from '@kenelafia/api-contract'
import { persistSealedChangeLogPatch, trackChangeLogSeal } from './auditSeal'
import type { KeyProvider } from './keyProvider'
import type { WriteContext } from './repository.types'
import { redactChangedFields, redactJournalPatch } from './repository.patch'

/** Advances persisted HLC inside the current transaction and returns sortable string form. */
export async function advancePersistedHlc(db: KenelafiaDB, deviceId: string): Promise<string> {
  const rec = (await db.singletons.get(SINGLETON.hlc)) as HlcSingleton | undefined
  const next = hlcSend(rec?.state ?? HLC_ZERO, nowMillis())
  const singleton: HlcSingleton = { key: SINGLETON.hlc, state: next }
  await db.singletons.put(singleton)
  return hlcToString(next, deviceId)
}

/**
 * In-transaction self-consistency check: re-reads what was just written to verify it is readable
 * and consistent (version, changeId) before commit. Not the power-cut recovery mechanism
 * (IndexedDB atomicity handles that) — defense in depth against an intra-transaction write bug.
 */
export async function assertEntityReadBack<T extends SyncMeta>(
  table: Table<T, string>,
  changeLog: KenelafiaDB['changeLog'],
  id: string,
  expectedVersion: number,
  seq: number,
  changeId: string,
): Promise<void> {
  const back = await table.get(id)
  if (!back || back.version !== expectedVersion) {
    throw new DurabilityAssertionError(`read-back of entity ${id} (version ${expectedVersion})`)
  }
  const logBack = await changeLog.get(seq)
  if (logBack?.changeId !== changeId) {
    throw new DurabilityAssertionError(`read-back of journal seq=${seq}`)
  }
}

export async function appendEntityChangeLog(
  db: KenelafiaDB,
  kind: SyncMeta['kind'],
  op: WriteOp,
  id: string,
  version: number,
  baseVersion: number | null,
  hlc: string,
  wallClock: string,
  ctx: WriteContext,
  changedFields: string[],
  patch: Record<string, unknown>,
  redactKeys: readonly string[] | undefined,
): Promise<{ seq: number; changeId: string }> {
  const changeId = newUuid()
  const entry: ChangeLogEntry = {
    changeId,
    entityType: kind,
    entityId: id,
    category: flowCategoryOf(kind),
    op,
    version,
    baseVersion,
    hlc,
    deviceId: ctx.deviceId,
    siteId: ctx.siteId,
    authorId: ctx.userId,
    wallClock,
    changedFields: redactChangedFields(changedFields, redactKeys),
    patch: redactJournalPatch(patch, redactKeys),
    syncState: 'pending',
    attemptCount: 0,
  }
  const seq = await db.changeLog.add(entry)
  return { seq, changeId }
}

/** Strip cleartext patch after the write transaction (crypto must stay outside Dexie rw). */
export function scheduleChangeLogSeal(
  db: KenelafiaDB,
  keyProvider: KeyProvider | undefined,
  ref: { seq: number; changeId: string; patch: Record<string, unknown> } | undefined,
): void {
  if (!ref) return
  const dek = keyProvider?.getDek()
  if (!dek) return
  const { seq, changeId, patch } = ref
  // Never awaited here: enrollment nests this repo inside a parent Dexie transaction, and
  // awaiting WebCrypto inside it would deadlock. The promise is tracked instead, so
  // `awaitPendingChangeLogSeals(db)` can wait for it and surface a sealing failure.
  trackChangeLogSeal(db, persistSealedChangeLogPatch(db, seq, changeId, patch, dek))
}
