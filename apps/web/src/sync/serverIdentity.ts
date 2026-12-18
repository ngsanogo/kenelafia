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

function rememberedOf(stored: SyncServerIdentitySingleton | undefined): RememberedServerIdentity | null {
  if (!stored) return null
  const { siteEpoch, maxAcceptedChanges, maxDeviceAcceptedChanges } = stored
  return maxDeviceAcceptedChanges === undefined
    ? { siteEpoch, maxAcceptedChanges }
    : { siteEpoch, maxAcceptedChanges, maxDeviceAcceptedChanges }
}

/**
 * Compare, fold into what is remembered, and persist the verdict with it.
 *
 * A recorded rollback stays until {@link resumeAfterServerRollback}, whatever the server says next
 * short of being another server: colleagues' pushes can bring its counts back above the marks, and
 * that proves nothing about what it lost. Read again as `ok`, the rollback was forgotten and this
 * workstation never sent back what only it held.
 */
async function observe(
  db: KenelafiaDB,
  stored: SyncServerIdentitySingleton | undefined,
  observed: Partial<ServerIdentity>,
): Promise<ServerIdentityVerdict> {
  const remembered = rememberedOf(stored)
  const verdict = compareServerIdentity(remembered, observed)
  if (stored?.verdict === 'rollback' && verdict !== 'replaced') return 'rollback'
  const next = rememberServerIdentity(remembered, observed)
  if (next) {
    await db.singletons.put({
      key: SINGLETON.syncServerIdentity,
      ...next,
      verdict,
      divergedAt: isDivergence(verdict) ? (stored?.divergedAt ?? new Date().toISOString()) : undefined,
    } satisfies SyncServerIdentitySingleton)
  }
  return verdict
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
  const observed = await fetchServerIdentity(opts)
  if (!observed) {
    // Offline must not launder a stored divergence, nor let the cycle go on past it: on a weak
    // link the identity request can fail where the push after it gets through.
    const kept = stored?.verdict ?? 'unverifiable'
    if (isDivergence(kept)) throw new ServerDivergenceError(kept)
    return kept
  }

  const verdict = await observe(db, stored, observed)
  if (isDivergence(verdict)) throw new ServerDivergenceError(verdict)
  return verdict
}

/**
 * What a push answered, recorded INSIDE the transaction that marks its changes accepted (ADR 0020):
 * every change this workstation holds as accepted is then under its marks. Recorded at the next
 * cycle's check only, the last push's changes were not, and a restore could drop them unseen.
 *
 * An answer with no identity (an older server) changes nothing, and neither does any answer once a
 * divergence is recorded: only {@link resumeAfterServerRollback} clears one. A push answered by a
 * server that went back records the divergence, and the next cycle stops on it.
 */
export async function recordPushedIdentity(
  db: KenelafiaDB,
  observed: Partial<ServerIdentity>,
): Promise<void> {
  const stored = await readServerIdentity(db)
  if (stored && isDivergence(stored.verdict)) return
  if (compareServerIdentity(null, observed) === 'unverifiable') return
  await observe(db, stored, observed)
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
  const observed = await fetchServerIdentity(opts)
  const adopted = adoptServerIdentity(observed)
  // The same server, whatever its counts say now: colleagues may have pushed it back above the marks.
  if (!adopted || adopted.siteEpoch !== stored.siteEpoch) throw new NoServerRollbackError()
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
