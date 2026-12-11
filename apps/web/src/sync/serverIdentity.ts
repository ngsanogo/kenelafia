import {
  adoptServerIdentity,
  compareServerIdentity,
  isDivergence,
  rememberServerIdentity,
  type DivergenceVerdict,
  type RememberedServerIdentity,
  type ServerIdentity,
  type ServerIdentityVerdict,
} from '@kenelafia/api-contract'
import type { KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type SyncServerIdentitySingleton } from '@kenelafia/domain/identity'
import { createSyncFetch, type SyncClientOptions } from './config'

/**
 * Client gate: same server we acked to? Divergence (wipe, restore, replace) may leave this workstation
 * as the only clinical copy — sync must stop before bytes move. Comparison lives in api-contract.
 */

/** Raised INSTEAD of syncing. Deliberately not a subclass of the sync HTTP errors. */
export class ServerDivergenceError extends Error {
  constructor(readonly verdict: DivergenceVerdict) {
    super(`server_divergence:${verdict}`)
    this.name = 'ServerDivergenceError'
  }
}

async function readServerIdentity(db: KenelafiaDB): Promise<SyncServerIdentitySingleton | undefined> {
  return (await db.singletons.get(SINGLETON.syncServerIdentity)) as
    SyncServerIdentitySingleton | undefined
}

/** The persisted divergence, or null when the last check was healthy. */
export async function readDivergence(db: KenelafiaDB): Promise<DivergenceVerdict | null> {
  const stored = await readServerIdentity(db)
  if (!stored || !isDivergence(stored.verdict)) return null
  return stored.verdict
}

/**
 * Ask the server who it is. Returns undefined when it cannot be reached or answers unusably —
 * indistinguishable from "offline" here, and deliberately so: an unreachable server is not evidence
 * of divergence, and the caller must not treat it as one.
 */
async function fetchServerIdentity(
  opts: SyncClientOptions,
): Promise<Partial<ServerIdentity> | undefined> {
  const syncFetch = createSyncFetch(opts)
  const res = await syncFetch('/api/v1/sync/status')
  if (!res.ok) return undefined
  const body = (await res.json()) as Partial<ServerIdentity>
  return body
}

/**
 * Top of `syncNow` — throws on divergence after persisting verdict so reload still shows it.
 * Unreachable server does not clear an earlier divergence.
 */
export async function assertServerIdentity(
  db: KenelafiaDB,
  opts: SyncClientOptions = {},
): Promise<ServerIdentityVerdict> {
  const stored = await readServerIdentity(db)
  const remembered: RememberedServerIdentity | null = stored
    ? { siteEpoch: stored.siteEpoch, maxAcceptedChanges: stored.maxAcceptedChanges }
    : null

  const observed = await fetchServerIdentity(opts)
  // Offline must not launder a stored divergence.
  if (!observed) return stored?.verdict ?? 'unverifiable'

  const verdict = compareServerIdentity(remembered, observed)
  const next = rememberServerIdentity(remembered, observed)

  if (next) {
    await db.singletons.put({
      key: SINGLETON.syncServerIdentity,
      ...next,
      verdict,
      divergedAt: isDivergence(verdict) ? (stored?.divergedAt ?? new Date().toISOString()) : undefined,
    } satisfies SyncServerIdentitySingleton)
  }

  if (isDivergence(verdict)) throw new ServerDivergenceError(verdict)
  return verdict
}

/** Thrown by {@link resumeAfterServerRollback} when there is no rollback to resume from. */
export class NoServerRollbackError extends Error {
  constructor() {
    super(
      'No server rollback to resume from: the server is not the restored one this workstation recorded.',
    )
    this.name = 'NoServerRollbackError'
  }
}

/**
 * After infra restore: re-send acked changes, clear pull cursors, adopt restored identity. Safe
 * because the server dedupes by `changeId`; refuses if verdict is not `rollback` or epoch mismatches.
 * Single transaction so a power cut leaves either divergence or resumed state.
 */
export async function resumeAfterServerRollback(
  db: KenelafiaDB,
  opts: SyncClientOptions = {},
): Promise<{ resent: number }> {
  const stored = await readServerIdentity(db)
  if (stored?.verdict !== 'rollback') throw new NoServerRollbackError()
  const remembered = { siteEpoch: stored.siteEpoch, maxAcceptedChanges: stored.maxAcceptedChanges }
  const observed = await fetchServerIdentity(opts)
  const adopted = adoptServerIdentity(observed)
  if (compareServerIdentity(remembered, observed) !== 'rollback' || !adopted) {
    throw new NoServerRollbackError()
  }
  return db.transaction('rw', [db.changeLog, db.singletons], async () => {
    const accepted = await db.changeLog.where('syncState').equals('acked').primaryKeys()
    for (const seq of accepted) {
      await db.changeLog.update(seq, { syncState: 'pending', nextAttemptAt: undefined })
    }
    // Every cursor is past what the restored server holds, and its re-stamps restart below them.
    await db.singletons.delete(SINGLETON.syncPull)
    await db.singletons.put({
      key: SINGLETON.syncServerIdentity,
      ...adopted,
      verdict: 'ok',
    } satisfies SyncServerIdentitySingleton)
    return { resent: accepted.length }
  })
}
