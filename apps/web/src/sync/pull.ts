import type { ReadGuard, ReadScope } from '@/auth/readGuard'
import { TABLE_READ_PERMISSION } from '@/repo/db/readGuardMiddleware'
import { ENTITY_TABLE, type KenelafiaDB } from '@/repo/db/schema'
import type { EntityKind, EntityPayload, SyncSummaryResponse } from '@kenelafia/api-contract'
import { SYNCABLE_ENTITY_KINDS, USER_SYNC_FORBIDDEN_KEYS, hlcNewer } from '@kenelafia/api-contract'
import { createSyncFetch, SyncHttpError, type SyncClientOptions } from './config'
import { stripSealedCleartext } from '@/repo/sealOptions'
import {
  advancePullCursorFromEntities,
  advanceSeqCursor,
  clearSeqCursors,
  readPullCursor,
  readSeqCursor,
  readSyncPullState,
} from './pullCursor'
import { pullPurges, readPurgeCursor, type PurgeReport } from './purgePull'
import { HLC_ZERO, hlcFromString, hlcReceive, isPlausibleRemoteHlc, type HlcState } from '@/core/hlc'
import { nowMillis } from '@/core/clock'
import { SINGLETON, type HlcSingleton } from '@kenelafia/domain/identity'
import {
  reconcileUsernames,
  syncHousekeepingContext,
  type UsernameRename,
} from '@/auth/usernameCollision'
import { isReadableSchemaVersion } from '@kenelafia/domain/syncMeta'
import { measureClockSkew } from './clockSkew'
import { isSealedKind, sealMergedRecord } from './sealMerged'
import type { KeyProvider } from '@/repo/keyProvider'
import { hydrateRowsBounded } from '@/repo/repository.hydrate'

/**
 * Pull client — reads entities from the server (`GET /api/v1/sync/entities/:entityType`) and merges
 * them locally (entity LWW via `updatedAtHlc`). Does not write to the changeLog: inbound data only.
 * It asks by change number (ADR 0006), and by clock with a server that does not number its
 * changes.
 *
 * There is no field merge here: the server merges, and the workstation seals what it merged
 * (ADR 0007). Without the facility key, or with an older server, it stores the server's envelope,
 * which the newest edit replaces whole (`sealedFieldMerge.test.ts`).
 *
 * Anti-loss: pull replaces the entire row, so it must never overwrite an entity that still has a
 * local write not yet pushed/acked (the locally modified field would be lost). `pullEntityType`
 * holds (`held`) those entities; they are reconciled after the next successful push and re-pull.
 */

interface FetchEntitiesResponse {
  entities: EntityPayload[]
  /** Change number of each entity, by id. Only from a server that numbers its changes (ADR 0006). */
  changeSeqs?: Record<string, number>
  nextSinceSeq?: number
  /** The entities are what the server merged, for this workstation to seal (ADR 0007). */
  merged?: boolean
  nextSinceHlc?: string
}

export interface PullTypeReport {
  entityType: EntityKind
  fetched: number
  applied: number
  skipped: number
  /** Entities received but not applied because an unpushed local write exists (anti-loss). */
  held: number
  /**
   * Entities refused because they carry a `schemaVersion` this build cannot read (a peer running a
   * newer application version). Refused, never partially applied — and the pull cursor stays behind
   * them so an updated build receives them again.
   */
  incompatible: number
  /** Login usernames disambiguated after User pull. */
  usernameRenames: UsernameRename[]
  /**
   * Server refused this type (403): the workstation role lacks read permission. Not an error —
   * least privilege. The type is skipped, the cursor does not advance, sync of other types
   * continues.
   */
  forbidden: boolean
}

export interface PullReport {
  types: PullTypeReport[]
  fetched: number
  applied: number
  skipped: number
  held: number
  incompatible: number
  usernameRenames: UsernameRename[]
  /** Local rows removed by the erasure feed this cycle. */
  purged: PurgeReport
  /** This workstation's clock against the server's, from this cycle's summary. */
  clockSkewMs?: number | null
}

/**
 * The subset of a stored Dexie row the merge path reads back: its LWW watermark, and (for User
 * rows) the local-only fields a server pull must never overwrite.
 */
type ExistingRow = {
  updatedAtHlc?: string
} & Record<string, unknown>

/** Fetch entities with cursor pagination (SSOT client pull). */
async function fetchEntities(
  entityType: EntityKind,
  opts: SyncClientOptions & { sinceHlc?: string; sinceSeq?: number; limit?: number } = {},
): Promise<FetchEntitiesResponse> {
  const syncFetch = createSyncFetch(opts)
  const params = new URLSearchParams()
  // Both cursors: a server that does not number its changes ignores this one.
  if (opts.sinceSeq !== undefined) {
    params.set('sinceSeq', String(opts.sinceSeq))
    if (isSealedKind(entityType)) params.set('merged', '1')
  }
  if (opts.sinceHlc) params.set('sinceHlc', opts.sinceHlc)
  if (opts.limit) params.set('limit', String(opts.limit))
  const qs = params.size > 0 ? `?${params.toString()}` : ''
  const res = await syncFetch(`/api/v1/sync/entities/${encodeURIComponent(entityType)}${qs}`)
  if (!res.ok) throw new SyncHttpError(res.status, 'fetch_entities_failed')
  const body = (await res.json()) as FetchEntitiesResponse
  return { ...body, entities: Array.isArray(body.entities) ? body.entities : [] }
}

/**
 * The server's "what changed?" probe: max HLC per readable type + max purge seq, in one request.
 * Returns `null` on any failure — a non-2xx, a network error, or a malformed body — meaning "fall
 * back to pulling every type". This is fail-safe: the summary can only ever let the client skip
 * work it has proven unnecessary, so a wrong or missing summary costs round trips, never data.
 * `maxPurgeSeq` in particular must be a finite number, or the erasure feed is pulled
 * unconditionally rather than risk skipping it on a bad value.
 */
async function fetchSyncSummary(
  opts: SyncClientOptions = {},
): Promise<(SyncSummaryResponse & { clockSkewMs: number | null }) | null> {
  try {
    const syncFetch = createSyncFetch(opts)
    const sentAt = Date.now()
    const res = await syncFetch('/api/v1/sync/summary')
    const receivedAt = Date.now()
    if (!res.ok) return null
    const body = (await res.json()) as Partial<SyncSummaryResponse>
    if (!body || typeof body !== 'object') return null
    if (typeof body.maxHlcByType !== 'object' || body.maxHlcByType === null) return null
    if (typeof body.maxPurgeSeq !== 'number' || !Number.isFinite(body.maxPurgeSeq)) return null
    const serverTime = typeof body.serverTime === 'string' ? body.serverTime : ''
    return {
      maxHlcByType: body.maxHlcByType,
      maxSeqByType: body.maxSeqByType ?? undefined,
      maxPurgeSeq: body.maxPurgeSeq,
      serverTime,
      clockSkewMs: measureClockSkew(serverTime, sentAt, receivedAt),
    }
  } catch {
    return null
  }
}

function toDexieRow(payload: EntityPayload, kind: EntityKind): Record<string, unknown> {
  // The server strips its pull responses to clearKeys + `enc` (sync/routes.ts); this is defense in
  // depth, in case a buggy or hostile server ever shipped sealed-domain cleartext back, which would
  // put unencrypted patient data into IndexedDB. Dropped before the row is written; `hydrate` reads
  // the envelope, so nothing consumed them.
  return {
    ...stripSealedCleartext(kind, payload),
    kind,
    del: payload.deletedAt ? 1 : 0,
  }
}

/**
 * Some of a User's fields live on the Dexie row and never travel — the password hash, the last
 * sign-in here. A pull replaces the whole row, so a pulled User keeps the workstation's own.
 */
function preserveLocalOnlyDexieFields(
  entityType: EntityKind,
  existing: ExistingRow | undefined,
  row: Record<string, unknown>,
): void {
  if (entityType !== 'User' || !existing) return
  for (const key of USER_SYNC_FORBIDDEN_KEYS) {
    if (existing[key] != null) row[key] = existing[key]
  }
}

/** What the pull does with one inbound entity; `applied` carries the row to write. */
export type InboundMerge =
  { outcome: 'incompatible' | 'held' | 'skipped' } | { outcome: 'applied'; row: Record<string, unknown> }

/**
 * Decides what one inbound entity does to the local row (LWW on `updatedAtHlc`). Pure: the page
 * loop of {@link pullEntityType} reads the existing rows and writes the applied ones in one batch.
 *
 * The order of the checks is the contract:
 *  1. `incompatible` — a shape this build cannot read (`isReadableSchemaVersion`) is refused whether
 *     or not it would have won the race. Winning is what makes it dangerous.
 *  2. `held` — an unpushed local write exists: the pull replaces the whole row, so writing it would
 *     lose the local edit (anti-loss).
 *  3. a kind that is not the pulled type is a broken server: it throws.
 *  4. `skipped` — the local copy is newer, or as new unless the server sent its merged record.
 *  5. `applied` — with the local-only fields carried over (a User's password and last sign-in).
 */
export function mergeInboundEntity(
  entityType: EntityKind,
  payload: EntityPayload,
  existing: ExistingRow | undefined,
  hasUnpushedLocalWrite: boolean,
  merged = false,
): InboundMerge {
  if (!isReadableSchemaVersion(payload.schemaVersion)) return { outcome: 'incompatible' }
  if (hasUnpushedLocalWrite) return { outcome: 'held' }
  if (payload.kind && payload.kind !== entityType) {
    throw new Error(`Type mismatch: expected ${entityType}, got ${payload.kind}`)
  }
  // At the same clock, what the server merged wins: after our own push it can also hold a
  // colleague's edit of another field, which our copy lacks.
  const stored = existing?.updatedAtHlc
  const keepStored = merged
    ? stored && hlcNewer(stored, payload.updatedAtHlc)
    : stored && !hlcNewer(payload.updatedAtHlc, stored)
  if (keepStored) return { outcome: 'skipped' }
  const row = toDexieRow(payload, entityType)
  preserveLocalOnlyDexieFields(entityType, existing, row)
  return { outcome: 'applied', row }
}

/**
 * The read a merge needs: the local rows of the very page the server sent. The server already
 * decided this role may receive that kind; reading the local copies to merge them is the
 * synchronisation's act, not the person's, so it must run under its own permission scope rather
 * than the signed-in role's.
 */
function mergeScopeFor(table: string): Extract<ReadScope, { kind: 'system' }> {
  const permission = TABLE_READ_PERMISSION[table]
  return {
    kind: 'system',
    reason: 'sync: merge the rows the server sent for this role',
    permits: permission ? [permission] : [],
  }
}

/** What converging two accounts that share an identifier reads, after a `User` page. */
const USERNAME_RECONCILE_SCOPE: Extract<ReadScope, { kind: 'system' }> = {
  kind: 'system',
  reason: 'sync: converge accounts that share an identifier after the accounts were pulled',
  permits: ['admin:users'],
}

/**
 * Entity ids of a type carrying a local change not yet acked (must not be overwritten by a pull).
 *
 * Reads only this type's unpushed rows via the `[entityType+syncState]` compound index, avoiding an
 * O(total_pending) scan across every type — the cost that bites hardest when a large outbox is
 * being drained over many pages after a long offline stretch.
 */
async function pendingEntityIds(db: KenelafiaDB, entityType: EntityKind): Promise<Set<string>> {
  const rows = await db.changeLog
    .where('[entityType+syncState]')
    .anyOf([
      [entityType, 'pending'],
      [entityType, 'error'],
      [entityType, 'in-flight'],
    ])
    .toArray()
  const ids = new Set<string>()
  for (const r of rows) ids.add(r.entityId)
  return ids
}

export async function pullEntityType(
  db: KenelafiaDB,
  entityType: EntityKind,
  opts: SyncClientOptions & { readGuard?: ReadGuard; keyProvider?: KeyProvider } = {},
  /**
   * Running clock maximum, supplied by `pullAll` so the merge happens only once per cycle. Absent
   * (isolated call, test harnesses) ⇒ this type merges on its own: the clock advances in both
   * cases, only the granularity changes. A single HLC, not the entities that produced it.
   */
  remoteClock?: { max: HlcState | null },
): Promise<PullTypeReport> {
  let sinceHlc = await readPullCursor(db, entityType)
  // Without the facility key, what the server merged cannot be sealed. Such a pull stays on the
  // clock cursor and the server's envelopes, and leaves the numbered cursor where it is: the next
  // pull with the key receives these records as merged.
  const dek = opts.keyProvider?.getDek()
  const numbered = dek !== undefined || !isSealedKind(entityType)
  let sinceSeq = numbered ? await readSeqCursor(db, entityType) : undefined
  let fetched = 0
  let applied = 0
  let skipped = 0
  let held = 0
  let incompatible = 0
  let usernameRenames: UsernameRename[] = []
  /**
   * Running max of the plausible remote HLCs seen — all the clock merge ever needs. Keeping only
   * the max, not every entity, matters on a workstation enrolling into a site with years of data:
   * holding every entity in memory (times ~28 types in `pullAll`) would exhaust it.
   */
  let remoteHlcMax: HlcState | null = null
  /**
   * HLC of the oldest record this cycle did not write — the ceiling the pull cursor must not cross.
   *
   * Covers both reasons a record can be left unwritten: refused (unreadable shape) and held (an
   * unpushed local edit would have been clobbered). Both are postponements, and the cursor is a
   * strict watermark, so both need the same protection.
   */
  let oldestUnwrittenHlc: string | undefined
  /** The same ceiling among change numbers, with a server that numbers its changes. */
  let firstUnwrittenSeq = Infinity
  const postponeCursorBelow = (hlc: string, seq = Infinity): void => {
    if (!oldestUnwrittenHlc || hlcNewer(oldestUnwrittenHlc, hlc)) oldestUnwrittenHlc = hlc
    firstUnwrittenSeq = Math.min(firstUnwrittenSeq, seq)
  }
  const table = db.table(ENTITY_TABLE[entityType])

  for (;;) {
    const page = await fetchEntities(entityType, { ...opts, sinceHlc, sinceSeq, limit: 500 })
    const seqs = page.changeSeqs
    if (page.entities.length === 0) break
    fetched += page.entities.length
    const merged = page.merged === true
    // Sealed before the transaction: crypto never runs inside one.
    const entities =
      merged && dek
        ? await hydrateRowsBounded(page.entities, (e) => sealMergedRecord(entityType, e, dek))
        : page.entities
    const ceilingBeforePage = oldestUnwrittenHlc

    await db.transaction('rw', [table, db.changeLog], async () => {
      const pending = await pendingEntityIds(db, entityType)
      // One batched read of the page's existing rows, not one `table.get` per entity: 500
      // sequential IndexedDB round trips inside the write transaction would lengthen it and starve
      // the UI on an entry-level device. `bulkGet` returns results in key order (undefined for
      // absent), so the map holds only the rows that exist.
      const ids = entities.map((e) => e.id)
      const existingRows = (await (opts.readGuard
        ? opts.readGuard.runAsSystem(mergeScopeFor(table.name), () => table.bulkGet(ids))
        : table.bulkGet(ids))) as (ExistingRow | undefined)[]
      const existingById = new Map<string, ExistingRow>()
      entities.forEach((e, i) => {
        const row = existingRows[i]
        if (row) existingById.set(e.id, row)
      })
      const rowsToPut: Record<string, unknown>[] = []

      for (const entity of entities) {
        const inbound = mergeInboundEntity(
          entityType,
          entity,
          existingById.get(entity.id),
          pending.has(entity.id),
          merged,
        )
        switch (inbound.outcome) {
          case 'incompatible':
            incompatible++
            postponeCursorBelow(entity.updatedAtHlc, seqs?.[entity.id])
            break
          case 'held':
            held++
            // A hold postpones the record; the cursor must postpone with it. Nothing else brings it
            // back: once the local edit is pushed, the server merges it field-aware and
            // `mergePayloadFieldAware` keeps the existing `updatedAtHlc` when the incoming entity is
            // older, so the server row stays at the peer's HLC — below a cursor that had moved on.
            postponeCursorBelow(entity.updatedAtHlc, seqs?.[entity.id])
            break
          case 'skipped':
            skipped++
            break
          case 'applied':
            rowsToPut.push(inbound.row)
            applied++
        }
      }

      if (rowsToPut.length > 0) await table.bulkPut(rowsToPut)
    })

    remoteHlcMax = foldRemoteHlcMax(page.entities, nowMillis(), remoteHlcMax)

    /**
     * Progress is committed per page, not once the whole type is drained, so an interrupted
     * catch-up (closed tab, low memory) resumes from where it left off rather than from zero.
     *
     * The watermark rule stays strict: once this cycle has left any record unwritten, the cursor
     * stops below it and never moves again this cycle, so the tail is re-delivered. When the
     * ceiling appears mid-page, only entities strictly older than it are kept — holding the cursor
     * lower, never higher, since re-applying is idempotent but skipping is data loss.
     */
    if (seqs) {
      // Same rule, on numbers: up to the end of the page, but never past a record left unwritten.
      const pageEnd = Math.max(...page.entities.map((e) => seqs[e.id] ?? 0))
      await advanceSeqCursor(db, entityType, Math.min(pageEnd, firstUnwrittenSeq - 1))
      if (page.nextSinceSeq === undefined) break
      sinceSeq = page.nextSinceSeq
      continue
    }
    if (!ceilingBeforePage) {
      const ceiling = oldestUnwrittenHlc
      const eligible = ceiling
        ? page.entities.filter((e) => hlcNewer(ceiling, e.updatedAtHlc))
        : page.entities
      await advancePullCursorFromEntities(db, entityType, eligible, nowMillis())
    }

    if (!page.nextSinceHlc || page.entities.length < 500) break
    sinceHlc = page.nextSinceHlc
  }

  /**
   * The cursor is a watermark: advancing it over an entity we did not write means this workstation
   * never asks for it again — worse than the field loss these checks prevent. So the cursor stops
   * below the oldest record left unwritten this cycle (refused or held alike), and everything from
   * there is re-delivered next cycle; re-applying already-written records is free since the merge
   * is idempotent.
   *
   * This matters as much for held records as for refused ones: `mergePayloadFieldAware` never
   * regresses bookkeeping, so once the local edit is pushed the server row settles at the peer's
   * HLC — below a cursor that had already moved past it, leaving the workstation stale forever
   * without this protection.
   */
  // The watermark itself is enforced inside the page loop above, where progress is committed.
  // Merging the clock per type would open one read-modify-write transaction on the same singleton
  // per type every cycle; `pullAll` folds one maximum instead and commits a single time.
  if (remoteClock) remoteClock.max = laterHlc(remoteClock.max, remoteHlcMax)
  else await commitRemoteHlc(db, remoteHlcMax)

  if (entityType === 'User' && applied > 0) {
    const syncCtx = await syncHousekeepingContext(db)
    if (syncCtx) {
      // Converging the identifiers reads every account row, which needs `admin:users`: it is the
      // synchronisation's act, like the merge above, so it runs under its own permission scope
      // rather than the signed-in person's role.
      const reconcile = () => reconcileUsernames(db, syncCtx)
      usernameRenames = await (opts.readGuard
        ? opts.readGuard.runAsSystem(USERNAME_RECONCILE_SCOPE, reconcile)
        : reconcile())
    }
  }

  return {
    entityType,
    fetched,
    applied,
    skipped,
    held,
    incompatible,
    usernameRenames,
    forbidden: false,
  }
}

/** Report for a type skipped as unauthorized — no bytes read, cursor unchanged. */
function forbiddenReport(entityType: EntityKind): PullTypeReport {
  return {
    entityType,
    fetched: 0,
    applied: 0,
    skipped: 0,
    held: 0,
    incompatible: 0,
    usernameRenames: [],
    forbidden: true,
  }
}

/**
 * Decides, from the server's changed-types summary and the local cursors, which kinds and whether
 * the erasure feed actually need pulling this cycle.
 *
 * A kind is pulled iff the server's max HLC for it is strictly newer than the local cursor — the
 * exact condition under which `GET /entities/:type` (`WHERE updated_at_hlc > cursor`) would return
 * a row, so a skipped kind provably has nothing to deliver. A kind absent from the summary is
 * likewise skipped. Same strict-cursor rule for the purge feed on the numeric seq; `hlcNewer` is a
 * plain string comparison identical to the server's, so client and server never disagree.
 *
 * With a server that numbers its changes (`maxSeqByType`), a kind is pulled iff its last number is
 * not the one we hold. A lower one means the server went back in time (`isSeqRewound`).
 */
export function selectPullTargets(
  summary: SyncSummaryResponse,
  state: {
    cursors: Partial<Record<string, string>>
    seqCursors?: Partial<Record<string, number>>
    purgeSeq: number
  },
): { types: EntityKind[]; pullPurges: boolean } {
  const maxSeqByType = summary.maxSeqByType
  const types = SYNCABLE_ENTITY_KINDS.filter((entityType) => {
    if (maxSeqByType) {
      const serverSeq = maxSeqByType[entityType]
      return serverSeq !== undefined && serverSeq !== (state.seqCursors?.[entityType] ?? 0)
    }
    const serverMax = summary.maxHlcByType[entityType]
    if (!serverMax) return false
    const cursor = state.cursors[entityType]
    return !cursor || hlcNewer(serverMax, cursor)
  })
  return { types: [...types], pullPurges: summary.maxPurgeSeq > state.purgeSeq }
}

/**
 * Has the server's numbering gone back below what this workstation already received? A record's
 * number only grows and its row is never removed, so this means an older database: its next changes
 * would get numbers our cursor has already passed.
 */
function isSeqRewound(
  maxSeqByType: SyncSummaryResponse['maxSeqByType'],
  seqCursors: Partial<Record<string, number>>,
): boolean {
  return SYNCABLE_ENTITY_KINDS.some((kind) => {
    const serverSeq = maxSeqByType?.[kind]
    return serverSeq !== undefined && serverSeq < (seqCursors[kind] ?? 0)
  })
}

/** A purge report for a cycle that skipped the erasure feed — nothing removed, cursor unchanged. */
function skippedPurgeReport(cursor: number): PurgeReport {
  return { deleted: 0, absent: 0, unknownKind: 0, cursor }
}

/** Pull all syncable types (stable order = contract order). */
export async function pullAll(
  db: KenelafiaDB,
  opts: SyncClientOptions & { readGuard?: ReadGuard; keyProvider?: KeyProvider } = {},
): Promise<PullReport> {
  // One probe before anything moves: the server's max HLC per readable type + max purge seq. On a
  // no-op cycle this replaces ~27 serial `GET /entities/:type` calls with a single request that
  // resolves to "nothing to pull". `null` means the server cannot serve it, so it falls back to
  // pulling every type and the purge feed. Fail-safe: the summary only ever removes
  // proven-unnecessary work.
  const summary = await fetchSyncSummary(opts)
  if (summary && isSeqRewound(summary.maxSeqByType, (await readSyncPullState(db)).seqCursors)) {
    await clearSeqCursors(db)
  }
  const targets = summary
    ? selectPullTargets(summary, await readSyncPullState(db))
    : { types: [...SYNCABLE_ENTITY_KINDS], pullPurges: true }

  // Erasure feed first, before any entity page: applying erasures ahead of the merge means a
  // record the subject asked to remove is not re-created by a page already in flight. The ordering
  // costs nothing if the cycle is interrupted — an erasure applied early and a pull that never
  // finished is strictly better than the reverse. Skipped only when the summary proves the feed
  // carries nothing new (`maxPurgeSeq <= purgeCursor`).
  const purged = targets.pullPurges
    ? await pullPurges(db, opts)
    : skippedPurgeReport(await readPurgeCursor(db))

  const types: PullTypeReport[] = []
  // Clock merged once for the whole cycle, on the max across all types (see `commitRemoteHlc`):
  // one transaction instead of one per type, and a single HLC rather than holding every entity of
  // every type in memory.
  const remoteClock: { max: HlcState | null } = { max: null }
  for (const entityType of targets.types) {
    try {
      types.push(await pullEntityType(db, entityType, opts, remoteClock))
    } catch (err) {
      // Server RBAC: 403 = this role may not read this type. Not an outage — least privilege. Skip
      // the type and continue others; 403 must never bubble to the engine (it would treat it as a
      // recoverable auth failure and re-enroll). On the summary path a forbidden kind is already
      // absent from `targets.types` (role-filtered server-side); this still guards the fallback
      // path, and any kind that becomes forbidden between summary and pull.
      if (err instanceof SyncHttpError && err.status === 403) {
        types.push(forbiddenReport(entityType))
        continue
      }
      throw err
    }
  }
  await commitRemoteHlc(db, remoteClock.max)
  return {
    types,
    fetched: types.reduce((n, t) => n + t.fetched, 0),
    applied: types.reduce((n, t) => n + t.applied, 0),
    skipped: types.reduce((n, t) => n + t.skipped, 0),
    held: types.reduce((n, t) => n + t.held, 0),
    incompatible: types.reduce((n, t) => n + t.incompatible, 0),
    usernameRenames: types.flatMap((t) => t.usernameRenames),
    purged,
    clockSkewMs: summary?.clockSkewMs ?? null,
  }
}

/** `a` or `b`, whichever is later. Null-tolerant so callers need no special first case. */
export function laterHlc(a: HlcState | null, b: HlcState | null): HlcState | null {
  if (!a) return b
  if (!b) return a
  if (b.lastMillis > a.lastMillis) return b
  if (b.lastMillis === a.lastMillis && b.counter > a.counter) return b
  return a
}

/**
 * Folds one page into the running clock maximum. Pure, and deliberately so: it is what lets the
 * pull keep a single HLC instead of every entity it ever saw.
 */
export function foldRemoteHlcMax(
  entities: readonly EntityPayload[],
  now: number,
  current: HlcState | null,
): HlcState | null {
  let remoteMax = current
  for (const entity of entities) {
    // A row whose HLC is unreadable is ignored, never fatal: it comes off the network, and a whole
    // page must not fall over for one malformed string.
    const parsed = entity.updatedAtHlc ? hlcFromString(entity.updatedAtHlc) : null
    if (!parsed) continue
    // Same treatment for an HLC that parses but is implausible: a workstation whose clock restarted
    // in the future would contaminate every other one permanently (see `isPlausibleRemoteHlc`). The
    // row is dropped from the max computation only — the entity itself has already been written;
    // it is the logical clock that refuses to learn from it.
    if (!isPlausibleRemoteHlc(parsed, now)) continue
    remoteMax = laterHlc(remoteMax, parsed)
  }
  return remoteMax
}

/**
 * Merges a remote HLC (called after the page loop, outside the write transaction). Without it the
 * physical component is only `Date.now()`, so a workstation whose clock lags would silently lose
 * every field race. Kept outside the transaction since advancing the clock need not be atomic with
 * the received rows.
 */
/** Writes the folded maximum into the local clock, if it teaches us anything. */
async function commitRemoteHlc(db: KenelafiaDB, remoteMax: HlcState | null): Promise<void> {
  if (!remoteMax) return

  await db.transaction('rw', db.singletons, async () => {
    const rec = (await db.singletons.get(SINGLETON.hlc)) as HlcSingleton | undefined
    const prev = rec?.state ?? HLC_ZERO

    // We merge only if the remote teaches us something. `hlcReceive` takes `max(prev, remote, now)`,
    // so merging unconditionally on every pull would drift the logical clock at each poll. It is
    // `hlcSend`'s role, at the moment of a write, to account for physical time; here we only learn
    // what the other workstations have seen.
    const remoteAhead =
      remoteMax.lastMillis > prev.lastMillis ||
      (remoteMax.lastMillis === prev.lastMillis && remoteMax.counter > prev.counter)
    if (!remoteAhead) return

    const singleton: HlcSingleton = {
      key: SINGLETON.hlc,
      state: hlcReceive(prev, remoteMax, nowMillis()),
    }
    await db.singletons.put(singleton)
  })
}
