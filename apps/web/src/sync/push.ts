import type { KenelafiaDB } from '@/repo/db/schema'
import type {
  PushChangesRequest,
  PushChangesResponse,
  SyncReviewListResponse,
  SyncReviewDismissResponse,
  SyncReviewRequeueResponse,
} from '@kenelafia/api-contract'
import {
  isSyncableEntityKind,
  SYNC_LIMITS,
  type WireChange,
  type SyncState,
} from '@kenelafia/api-contract'
import type { KeyProvider } from '@/repo/keyProvider'
import type { ReadGuard } from '@/auth/readGuard'
import {
  createSyncFetch,
  SyncHttpError,
  loadPersonSession,
  readProblem,
  type SyncClientOptions,
} from './config'
import { toWireChange } from './enroll'
import { recordPushedIdentity } from './serverIdentity'
import { shouldPushAttachmentChange } from './attachmentSync'

const BATCH_SIZE = 50
const BACKOFF_BASE_MS = 5_000
const BACKOFF_MAX_MS = 300_000

/**
 * Bytes held back from the server's `maxPushBodyBytes` for the request envelope
 * (`{"siteId":…,"deviceId":…,"changes":[…]}`), the inter-change commas, and a safety margin, so a
 * batch we assemble under the budget cannot cross the cap once serialized whole.
 */
const PUSH_BODY_RESERVE_BYTES = 64 * 1024

const bodyEncoder = new TextEncoder()
function byteLength(s: string): number {
  return bodyEncoder.encode(s).length
}

export interface PushReport {
  pushed: number
  acked: number
  errors: number
  review: number
  skipped: number
}

function backoffMs(attemptCount: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** attemptCount, BACKOFF_MAX_MS)
}

function isReady(entry: { syncState: SyncState; nextAttemptAt?: string }, now: Date): boolean {
  if (entry.syncState !== 'pending' && entry.syncState !== 'error') return false
  if (!entry.nextAttemptAt) return true
  return new Date(entry.nextAttemptAt) <= now
}

/** A change log entry as `collectReadyChanges` returns it. */
export type ReadyChange = Awaited<ReturnType<typeof collectReadyChanges>>[number]

const isUserCreate = (e: { entityType: string; op: string }): boolean =>
  e.entityType === 'User' && e.op === 'create'

/**
 * Every change ready to push, in seq order — the one outbox scan a cycle needs.
 *
 * Excludes system/debug/credentials (not syncable), changes still in backoff (`isReady`), and
 * attachment changes whose blob has not uploaded yet. `pushAll` scans once with this and slices the
 * result into batches; `selectPendingChanges` applies the bootstrap ordering and takes one batch.
 */
async function collectReadyChanges(db: KenelafiaDB, readGuard?: ReadGuard) {
  const now = new Date()
  const candidates = await db.changeLog.where('syncState').anyOf(['pending', 'error']).sortBy('seq')

  const ready: typeof candidates = []
  for (const e of candidates) {
    if (!isSyncableEntityKind(e.entityType) || !isReady(e, now)) continue
    if (e.entityType === 'Attachment') {
      const ok = await shouldPushAttachmentChange(db, e.entityId, e.op, readGuard)
      if (!ok) continue
    }
    ready.push(e)
  }
  return ready
}

/**
 * Orders one cycle's ready changes into push batches without re-scanning the outbox per batch.
 *
 * - Server rejects unknown authors, so bootstrap `User` creates must leave in their own batches,
 *   before any clinical data — never mixed into a batch with it. When both are pending the batches
 *   are `[user-create chunks…, then the rest…]`; otherwise a single seq-ordered stream.
 * - Each batch is `BATCH_SIZE` at most, in seq order, exactly as `selectPendingChanges` sliced it.
 */
function orderReadyIntoBatches(ready: readonly ReadyChange[]): ReadyChange[][] {
  const userCreates = ready.filter(isUserCreate)
  const rest = ready.filter((e) => !isUserCreate(e))
  const ordered =
    userCreates.length > 0 && rest.length > 0
      ? [...chunk(userCreates, BATCH_SIZE), ...chunk(rest, BATCH_SIZE)]
      : chunk(ready, BATCH_SIZE)
  return ordered
}

/** Splits a seq-ordered list into `size`-long batches; the last may be shorter. */
function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Selects one batch of changes ready to push (excludes system/debug/credentials). */
export async function selectPendingChanges(db: KenelafiaDB, limit = BATCH_SIZE, readGuard?: ReadGuard) {
  const ready = await collectReadyChanges(db, readGuard)

  // Server rejects unknown authors — bootstrap User creates must leave before clinical data.
  const userCreates = ready.filter(isUserCreate)
  const hasNonUser = ready.some((e) => !isUserCreate(e))
  const pool = userCreates.length > 0 && hasNonUser ? userCreates : ready

  return pool.slice(0, limit)
}

/** Marks entries in-flight before send (acquire). */
async function markInFlight(db: KenelafiaDB, seqs: number[]): Promise<void> {
  await db.transaction('rw', db.changeLog, async () => {
    for (const seq of seqs) {
      await db.changeLog.update(seq, { syncState: 'in-flight' satisfies SyncState })
    }
  })
}

async function applyPushResult(
  db: KenelafiaDB,
  entries: { seq?: number; changeId: string; attemptCount: number }[],
  response: PushChangesResponse,
): Promise<PushReport> {
  const report: PushReport = { pushed: entries.length, acked: 0, errors: 0, review: 0, skipped: 0 }
  const resultById = new Map(response.results.map((r) => [r.changeId, r]))
  const ackSet = new Set(response.acked)

  await db.transaction('rw', [db.changeLog, db.singletons], async () => {
    for (const entry of entries) {
      if (entry.seq == null) continue
      const result = resultById.get(entry.changeId)
      if (ackSet.has(entry.changeId)) {
        await db.changeLog.update(entry.seq, {
          syncState: 'acked' satisfies SyncState,
          nextAttemptAt: undefined,
          errorHash: undefined,
        })
        report.acked++
        if (result?.outcome === 'skipped' || result?.outcome === 'duplicate') report.skipped++
        continue
      }
      if (result?.outcome === 'review') {
        await db.changeLog.update(entry.seq, {
          syncState: 'review' satisfies SyncState,
          nextAttemptAt: undefined,
        })
        report.review++
        continue
      }
      const nextAttempt = new Date(Date.now() + backoffMs(entry.attemptCount + 1)).toISOString()
      await db.changeLog.update(entry.seq, {
        syncState: 'error' satisfies SyncState,
        attemptCount: entry.attemptCount + 1,
        nextAttemptAt: nextAttempt,
        errorHash: result?.reason ?? 'push_rejected',
      })
      report.errors++
    }
    await recordPushedIdentity(db, response)
  })

  return report
}

async function revertInFlight(db: KenelafiaDB, seqs: number[]): Promise<void> {
  await db.transaction('rw', db.changeLog, async () => {
    for (const seq of seqs) {
      await db.changeLog.update(seq, { syncState: 'pending' satisfies SyncState })
    }
  })
}

/**
 * Quarantine changes that cannot fit in a push body on their own — mark them `error` with a
 * distinct reason and a long backoff, so a single oversized record (a huge ClinicalReport, say)
 * cannot freeze a workstation's sync by monopolising every batch. It stays visible in the outbox
 * (`change_too_large`) for an operator; it is not silently dropped.
 */
async function quarantineOversized(db: KenelafiaDB, entries: readonly ReadyChange[]): Promise<void> {
  if (entries.length === 0) return
  const nextAttempt = new Date(Date.now() + BACKOFF_MAX_MS).toISOString()
  await db.transaction('rw', db.changeLog, async () => {
    for (const e of entries) {
      if (e.seq == null) continue
      await db.changeLog.update(e.seq, {
        syncState: 'error' satisfies SyncState,
        attemptCount: (e.attemptCount ?? 0) + 1,
        nextAttemptAt: nextAttempt,
        errorHash: 'change_too_large',
      })
    }
  })
}

interface PackedBatch {
  send: ReadyChange[]
  sendWire: WireChange[]
  /** Fit under the budget but did not make this body — stay `pending` for the next batch. */
  defer: ReadyChange[]
  /** Bigger than the whole budget alone — can never be sent, quarantined. */
  oversized: ReadyChange[]
}

/**
 * Carve a byte-capped prefix out of a count batch so the serialized body stays under the server's
 * `maxPushBodyBytes`.
 *
 * Sending the full patch roughly doubles a sealed change's wire size (the full cleartext travels
 * beside the `enc` envelope), so a 50-change count batch of large records can exceed 2 MiB;
 * without a byte cap, the server 413s and the same batch is reselected every cycle, so the outbox
 * never drains. Packing greedily in seq order preserves ordering: what does not fit stays
 * `pending` and leaves in the next batch.
 */
export function packChangesUnderBudget(
  entries: readonly ReadyChange[],
  wire: readonly WireChange[],
): PackedBatch {
  const budget = SYNC_LIMITS.maxPushBodyBytes - PUSH_BODY_RESERVE_BYTES
  const out: PackedBatch = { send: [], sendWire: [], defer: [], oversized: [] }
  let used = 0
  let full = false
  for (let i = 0; i < entries.length; i++) {
    if (full) {
      out.defer.push(entries[i])
      continue
    }
    const size = byteLength(JSON.stringify(wire[i]))
    if (size > budget) {
      out.oversized.push(entries[i]) // cannot fit even alone
      continue
    }
    if (out.send.length > 0 && used + size > budget) {
      full = true
      out.defer.push(entries[i])
      continue
    }
    out.send.push(entries[i])
    out.sendWire.push(wire[i])
    used += size
  }
  return out
}

export async function pushPendingChanges(
  db: KenelafiaDB,
  siteId: string,
  deviceId: string,
  opts: SyncClientOptions & {
    keyProvider?: KeyProvider
    readGuard?: ReadGuard
    /**
     * A batch already selected by `pushAll` this cycle. When present, this call skips its own
     * outbox scan and pushes exactly these entries — that is what turns the per-cycle scan count
     * from O(batches) back to 1. Absent (a direct call / test): scan for one batch as before.
     */
    preselected?: ReadyChange[]
  } = {},
): Promise<PushReport> {
  const pending = opts.preselected ?? (await selectPendingChanges(db, BATCH_SIZE, opts.readGuard))
  if (pending.length === 0) {
    return { pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 }
  }

  const seqs = pending.map((e) => e.seq).filter((s): s is number => s != null)
  await markInFlight(db, seqs)

  const syncFetch = createSyncFetch(opts)
  // Fail closed before any wire work when the person JWT is missing: mutating sync needs
  // it, and a 401 after marking in-flight is a worse UX than refusing here.
  const person =
    opts.personSession !== undefined ? opts.personSession : loadPersonSession(opts.siteId ?? siteId)
  if (!person) {
    await revertInFlight(db, seqs)
    throw new SyncHttpError(401, 'auth.person_session_required')
  }

  // Seal each change, then carve a byte-capped prefix so the body stays under the server's
  // maxPushBodyBytes (a count batch of large sealed records can exceed 2 MiB — see
  // packChangesUnderBudget). Oversized-alone changes are quarantined; the rest of this count batch
  // that did not fit go back to pending and leave in a later batch.
  const dek = opts.keyProvider?.getDek()
  const wire = await Promise.all(pending.map((e) => toWireChange(e, dek)))
  const packed = packChangesUnderBudget(pending, wire)

  await quarantineOversized(db, packed.oversized)
  const deferSeqs = packed.defer.map((e) => e.seq).filter((s): s is number => s != null)
  if (deferSeqs.length > 0) await revertInFlight(db, deferSeqs)
  const sentSeqs = packed.send.map((e) => e.seq).filter((s): s is number => s != null)

  if (packed.send.length === 0) {
    // Nothing could be sent — every remaining entry was oversized (now quarantined). Count them as
    // errors so the engine refuses a green badge; the outbox does not spin (they are in backoff).
    return { pushed: 0, acked: 0, errors: packed.oversized.length, review: 0, skipped: 0 }
  }

  const body: PushChangesRequest = { siteId, deviceId, changes: packed.sendWire }
  try {
    const res = await syncFetch('/api/v1/sync/push', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const { code } = await readProblem(res)
      // A 413 on a lone change means it exceeds the server cap even though our byte estimate passed
      // it — quarantine it rather than revert to an eternal retry of the same too-large body.
      if (res.status === 413 && packed.send.length === 1) {
        await quarantineOversized(db, packed.send)
        return { pushed: 1, acked: 0, errors: 1 + packed.oversized.length, review: 0, skipped: 0 }
      }
      await revertInFlight(db, sentSeqs)
      throw new SyncHttpError(res.status, code)
    }
    const response = (await res.json()) as PushChangesResponse
    const report = await applyPushResult(db, packed.send, response)
    report.errors += packed.oversized.length
    // Object-store purge runs after the clinical batch commits; failures must still count as soft
    // push errors so the engine refuses a green "fully synced" badge.
    if (response.attachmentPurgeFailed && response.attachmentPurgeFailed > 0) {
      report.errors += response.attachmentPurgeFailed
    }
    return report
  } catch (err) {
    if (!(err instanceof SyncHttpError)) await revertInFlight(db, sentSeqs)
    throw err
  }
}

/** Push loop until the queue is drained or the batch limit is reached. */
export async function pushAll(
  db: KenelafiaDB,
  siteId: string,
  deviceId: string,
  opts: SyncClientOptions & {
    maxBatches?: number
    keyProvider?: KeyProvider
    readGuard?: ReadGuard
  } = {},
): Promise<PushReport> {
  const maxBatches = opts.maxBatches ?? 20
  const total: PushReport = { pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 }

  // One outbox scan per cycle, then push its batches: scanning once and slicing into batches is
  // O(outbox) rather than O(outbox × batches), which matters for a device catching up after a week
  // offline (large outbox, many batches). Same changes, same seq order, same bootstrap "User
  // creates first, in their own batches" rule (see `orderReadyIntoBatches`). Entries a batch does
  // not touch stay `pending`, so a later batch's `markInFlight` still applies to them; a hard
  // failure still throws out of the loop.
  const batches = orderReadyIntoBatches(await collectReadyChanges(db, opts.readGuard))
  for (const preselected of batches.slice(0, maxBatches)) {
    const batch = await pushPendingChanges(db, siteId, deviceId, { ...opts, preselected })
    total.pushed += batch.pushed
    total.acked += batch.acked
    total.errors += batch.errors
    total.review += batch.review
    total.skipped += batch.skipped
    if (batch.pushed === 0) break
  }
  return total
}

export async function fetchSyncStatus(opts: SyncClientOptions = {}): Promise<unknown> {
  const syncFetch = createSyncFetch(opts)
  const res = await syncFetch('/api/v1/sync/status')
  if (!res.ok) throw new SyncHttpError(res.status, 'status_failed')
  // HTTP body is untyped at the boundary → `unknown`; caller validates/narrows.
  return res.json() as Promise<unknown>
}

export async function fetchReviewItems(opts: SyncClientOptions = {}): Promise<SyncReviewListResponse> {
  const syncFetch = createSyncFetch(opts)
  const res = await syncFetch('/api/v1/sync/review')
  if (!res.ok) throw new SyncHttpError(res.status, 'review_list_failed')
  return (await res.json()) as SyncReviewListResponse
}

export async function dismissReviewItem(
  changeId: string,
  opts: SyncClientOptions = {},
): Promise<SyncReviewDismissResponse> {
  const syncFetch = createSyncFetch(opts)
  const res = await syncFetch(`/api/v1/sync/review/${encodeURIComponent(changeId)}`, {
    method: 'DELETE',
  })
  if (!res.ok) throw new SyncHttpError(res.status, 'review_dismiss_failed')
  return (await res.json()) as SyncReviewDismissResponse
}

/**
 * Ask the server to replay a parked change against its current state.
 *
 * The server holds the payload and re-applies it itself, so the returned outcome is the real
 * verdict — there is no local re-push to do afterwards. A 409 means the reason is terminal
 * (the UI only offers Retry for retryable reasons, so it should not normally be reachable).
 */
export async function retryReviewItem(
  changeId: string,
  opts: SyncClientOptions = {},
): Promise<SyncReviewRequeueResponse> {
  const syncFetch = createSyncFetch(opts)
  const res = await syncFetch(`/api/v1/sync/review/${encodeURIComponent(changeId)}/requeue`, {
    method: 'POST',
  })
  if (!res.ok) throw new SyncHttpError(res.status, (await readProblem(res)).code)
  return (await res.json()) as SyncReviewRequeueResponse
}
