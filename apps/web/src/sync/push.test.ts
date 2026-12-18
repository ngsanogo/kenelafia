/**
 * The outbox push mid-flight failure matrix.
 *
 * `sync.test.ts` covers the happy path (mark → acked) and the person-session refusal. This suite
 * covers what a crash or a bad server does to an entry that is already `in-flight`: the send must
 * either advance the entry to a terminal state (`acked`/`review`) or put it back to `pending` so
 * the next cycle retries it — never leave it stranded `in-flight`, which `selectPendingChanges`
 * would skip forever. A wrong `syncState` here is silent data loss nobody can see from the screen,
 * so every branch is pinned and each revert is proven by sabotage (break `revertInFlight` and the
 * two revert tests go red).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { WriteContext } from '@/repo/repository'
import type { PasswordHash, PushChangesResponse, SyncState } from '@kenelafia/api-contract'
import { recoverOutbox } from '@/repo/outbox'
import { SYNC_LIMITS, type WireChange } from '@kenelafia/api-contract'
import {
  pushAll,
  pushPendingChanges,
  packChangesUnderBudget,
  selectPendingChanges,
  type ReadyChange,
} from './push'

/** A stored hash's shape; never verified here, so its digest is a placeholder. */
const FAKE_HASH: PasswordHash = {
  kdf: 'argon2id',
  hash: 'h',
  salt: 's',
  iterations: 2,
  memory: 19_456,
  parallelism: 1,
}

let dbCounter = 0
let db: KenelafiaDB
let dbName: string

const ctx: WriteContext = {
  siteId: 'site-push-1',
  deviceId: 'device-push-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

/** A session key provider holding a fresh DEK — sync must work on sealed rows, as it does live. */
async function sessionKey(): Promise<SessionKeyProvider> {
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  return kp
}

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Push',
    codePrefix: 'CSP',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

/** Create one syncable pending Patient and return its change-log coordinates. */
async function seedPendingPatient(kp: SessionKeyProvider): Promise<{ seq: number; changeId: string }> {
  const repos = makeRepositories(db, kp)
  await repos.patients.create(
    {
      family: 'Koné',
      given: ['Ami'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  const pending = await selectPendingChanges(db)
  expect(pending.length, 'a create should leave exactly one syncable pending change').toBe(1)
  const entry = pending[0]
  return { seq: entry.seq!, changeId: entry.changeId }
}

async function stateOf(seq: number): Promise<SyncState | undefined> {
  return (await db.changeLog.get(seq))?.syncState
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function pushOpts(kp: SessionKeyProvider, fetchFn: typeof fetch) {
  return {
    token: 'test-token',
    personSession: 'test-person-session',
    baseUrl: 'http://sync.test',
    fetchFn,
    keyProvider: kp,
  }
}

beforeEach(async () => {
  dbName = `test-push-${dbCounter++}`
  db = openDb(dbName)
  await seedSite()
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('pushPendingChanges — mid-flight failure matrix', () => {
  it('reverts an in-flight entry to pending on an HTTP error, without spending a retry attempt', async () => {
    const kp = await sessionKey()
    const { seq } = await seedPendingPatient(kp)
    const fetchFn = vi.fn(() => Promise.resolve(jsonResponse({ code: 'server_boom' }, 500)))

    await expect(
      pushPendingChanges(db, ctx.siteId, ctx.deviceId, pushOpts(kp, fetchFn)),
    ).rejects.toMatchObject({ status: 500, message: expect.stringContaining('server_boom') })

    // Back to pending (not stranded in-flight, not bumped to error): an HTTP error is a transport
    // failure, so the change is retried as-is on the next cycle rather than counted as a rejection.
    expect(await stateOf(seq)).toBe('pending')
    expect((await db.changeLog.get(seq))?.attemptCount).toBe(0)
    expect(fetchFn).toHaveBeenCalledOnce()
    expect((await selectPendingChanges(db)).length).toBe(1)
  })

  it('reverts an in-flight entry to pending on a network error and rethrows the original error', async () => {
    const kp = await sessionKey()
    const { seq } = await seedPendingPatient(kp)
    const networkError = new TypeError('network down')
    const fetchFn = vi.fn(() => Promise.reject(networkError))

    await expect(pushPendingChanges(db, ctx.siteId, ctx.deviceId, pushOpts(kp, fetchFn))).rejects.toBe(
      networkError,
    )

    expect(await stateOf(seq)).toBe('pending')
    expect((await selectPendingChanges(db)).length).toBe(1)
  })

  it('marks a change error with a backoff when the server neither acks it nor sends it to review', async () => {
    const kp = await sessionKey()
    const { seq } = await seedPendingPatient(kp)
    // A response that omits the change entirely: not acked, no result. push must treat that as a soft
    // error to retry with backoff, not as success and not as a permanent drop.
    const response: PushChangesResponse = { acked: [], results: [], serverTime: nowIso() }
    const fetchFn = vi.fn(() => Promise.resolve(jsonResponse(response)))

    const report = await pushPendingChanges(db, ctx.siteId, ctx.deviceId, pushOpts(kp, fetchFn))

    expect(report.errors).toBe(1)
    expect(report.acked).toBe(0)
    const entry = await db.changeLog.get(seq)
    expect(entry?.syncState).toBe('error')
    expect(entry?.attemptCount).toBe(1)
    expect(entry?.errorHash).toBe('push_rejected')
    expect(
      entry?.nextAttemptAt,
      'a backoff must be scheduled so it is not retried immediately',
    ).toBeTruthy()
    expect(new Date(entry!.nextAttemptAt!).getTime()).toBeGreaterThan(Date.now())
    // Still selectable once the backoff elapses; not selectable right now.
    expect((await selectPendingChanges(db)).length).toBe(0)
  })

  it('keeps a deferred change to send again: the server holds no record for it to change yet', async () => {
    const kp = await sessionKey()
    const { seq, changeId } = await seedPendingPatient(kp)
    const response: PushChangesResponse = {
      acked: [],
      results: [{ changeId, outcome: 'deferred', reason: 'update_without_base' }],
      serverTime: nowIso(),
    }
    const fetchFn = vi.fn(() => Promise.resolve(jsonResponse(response)))

    await pushPendingChanges(db, ctx.siteId, ctx.deviceId, pushOpts(kp, fetchFn))

    const entry = await db.changeLog.get(seq)
    expect(entry?.syncState).toBe('error')
    expect(entry?.errorHash).toBe('update_without_base')
    expect(entry?.nextAttemptAt).toBeTruthy()
  })

  it('records the counts a push answered, with the acknowledgement of its changes', async () => {
    const kp = await sessionKey()
    const { seq, changeId } = await seedPendingPatient(kp)
    await db.singletons.put({
      key: SINGLETON.syncServerIdentity,
      siteEpoch: 'epoch-1',
      maxAcceptedChanges: 40,
      maxDeviceAcceptedChanges: 6,
      verdict: 'ok',
    })
    const response: PushChangesResponse = {
      acked: [changeId],
      results: [{ changeId, outcome: 'applied' }],
      serverTime: nowIso(),
      siteEpoch: 'epoch-1',
      acceptedChanges: 41,
      deviceAcceptedChanges: 7,
    }
    const fetchFn = vi.fn(() => Promise.resolve(jsonResponse(response)))

    await pushPendingChanges(db, ctx.siteId, ctx.deviceId, pushOpts(kp, fetchFn))

    expect(await stateOf(seq)).toBe('acked')
    expect(await db.singletons.get(SINGLETON.syncServerIdentity)).toMatchObject({
      maxAcceptedChanges: 41,
      maxDeviceAcceptedChanges: 7,
      verdict: 'ok',
    })
  })

  it('moves a change to review (terminal, no backoff) when the server returns a review outcome', async () => {
    const kp = await sessionKey()
    const { seq, changeId } = await seedPendingPatient(kp)
    const response: PushChangesResponse = {
      acked: [],
      results: [{ changeId, outcome: 'review' }],
      serverTime: nowIso(),
    }
    const fetchFn = vi.fn(() => Promise.resolve(jsonResponse(response)))

    const report = await pushPendingChanges(db, ctx.siteId, ctx.deviceId, pushOpts(kp, fetchFn))

    expect(report.review).toBe(1)
    const entry = await db.changeLog.get(seq)
    expect(entry?.syncState).toBe('review')
    // Review is a dead-letter awaiting a human — it must not carry a retry schedule.
    expect(entry?.nextAttemptAt).toBeUndefined()
    expect((await selectPendingChanges(db)).length).toBe(0)
  })

  it('counts a post-commit attachment purge failure as a soft push error', async () => {
    const kp = await sessionKey()
    const { seq, changeId } = await seedPendingPatient(kp)
    // The clinical batch is acked, but the server could not delete some attachment bytes afterwards.
    // The engine must not show a green "fully synced" badge, so these count toward report.errors.
    const response: PushChangesResponse = {
      acked: [changeId],
      results: [{ changeId, outcome: 'applied' }],
      serverTime: nowIso(),
      attachmentPurgeFailed: 2,
    }
    const fetchFn = vi.fn(() => Promise.resolve(jsonResponse(response)))

    const report = await pushPendingChanges(db, ctx.siteId, ctx.deviceId, pushOpts(kp, fetchFn))

    expect(report.acked).toBe(1)
    expect(report.errors).toBe(2)
    expect(await stateOf(seq)).toBe('acked')
  })

  it('recovers an entry left in-flight by a crash and pushes it successfully on the next cycle', async () => {
    const kp = await sessionKey()
    const { seq, changeId } = await seedPendingPatient(kp)

    // Simulate a power cut after markInFlight committed but before the send resolved: the row is
    // left `in-flight`, which selectPendingChanges skips — so without recovery it would never sync
    // again.
    await db.changeLog.update(seq, { syncState: 'in-flight' satisfies SyncState })
    expect((await selectPendingChanges(db)).length, 'an in-flight row is not selectable').toBe(0)

    const recovery = await recoverOutbox(db)
    expect(recovery.requeued).toBe(1)
    expect(await stateOf(seq)).toBe('pending')

    const response: PushChangesResponse = {
      acked: [changeId],
      results: [{ changeId, outcome: 'applied' }],
      serverTime: nowIso(),
    }
    const fetchFn = vi.fn(() => Promise.resolve(jsonResponse(response)))
    const report = await pushPendingChanges(db, ctx.siteId, ctx.deviceId, pushOpts(kp, fetchFn))

    expect(report.acked).toBe(1)
    expect(await stateOf(seq)).toBe('acked')
  })
})

/**
 * `pushAll` scans the outbox once per cycle and slices it into batches, instead of re-materialising
 * the whole pending+error set once per batch (O(outbox × batches)). The wire behaviour must be
 * byte-for-byte identical: same changes, same seq order, and the bootstrap rule that `User` creates
 * leave in their own batches before any clinical data.
 */
describe('pushAll — one outbox scan per cycle, unchanged wire order (#346)', () => {
  /** A fetch that acks every change it is sent and records each request's (entityType, op) list. */
  function recordingAckFetch(batches: { entityType: string; op: string }[][]): typeof fetch {
    const fn: typeof fetch = (_url, init) => {
      const raw = typeof init?.body === 'string' ? init.body : '{"changes":[]}'
      const body = JSON.parse(raw) as {
        changes: { changeId: string; entityType: string; op: string }[]
      }
      batches.push(body.changes.map((c) => ({ entityType: c.entityType, op: c.op })))
      const response: PushChangesResponse = {
        acked: body.changes.map((c) => c.changeId),
        results: [],
        serverTime: nowIso(),
      }
      return Promise.resolve(jsonResponse(response))
    }
    return fn
  }

  it('scans changeLog by syncState exactly ONCE for a multi-batch cycle', async () => {
    const kp = await sessionKey()
    const repos = makeRepositories(db, kp)
    // 55 > BATCH_SIZE (50): this spans two batches, so the scan-once guarantee actually matters.
    for (let i = 0; i < 55; i++) {
      await repos.patients.create(
        {
          family: `Fam${i}`,
          given: ['G'],
          gender: 'female',
          birthDate: '1990-01-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        ctx,
      )
    }
    const whereSpy = vi.spyOn(db.changeLog, 'where')
    const report = await pushAll(db, ctx.siteId, ctx.deviceId, pushOpts(kp, recordingAckFetch([])))
    expect(report.pushed).toBe(55)
    expect(report.acked).toBe(55)
    // The whole cycle read the outbox by its syncState index exactly once (collectReadyChanges).
    // Reverting to per-batch selection makes this two — the O(outbox × batches) regression. (Dexie's
    // own `.update` calls `where` with other args, so count only the `syncState` scans.) The call
    // arg is typed as `where`'s equality-object overload, hence the widening cast.
    const calls = whereSpy.mock.calls as unknown as unknown[][]
    const syncStateScans = calls.filter((c) => c[0] === 'syncState')
    expect(syncStateScans).toHaveLength(1)
    whereSpy.mockRestore()
  })

  it('still sends User creates in their own batches, before clinical, never mixed', async () => {
    const kp = await sessionKey()
    const repos = makeRepositories(db, kp)
    await repos.users.create(
      {
        name: 'Dr A',
        username: 'dra',
        role: 'Physician',
        passwordHash: FAKE_HASH,
      },
      ctx,
    )
    await repos.users.create(
      {
        name: 'Dr B',
        username: 'drb',
        role: 'Physician',
        passwordHash: FAKE_HASH,
      },
      ctx,
    )
    for (let i = 0; i < 3; i++) {
      await repos.patients.create(
        {
          family: `Pat${i}`,
          given: ['G'],
          gender: 'female',
          birthDate: '1990-01-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        ctx,
      )
    }
    const batches: { entityType: string; op: string }[][] = []
    await pushAll(db, ctx.siteId, ctx.deviceId, pushOpts(kp, recordingAckFetch(batches)))

    const isUserCreate = (c: { entityType: string; op: string }) =>
      c.entityType === 'User' && c.op === 'create'
    // No batch mixes a bootstrap User create with clinical data (the unknown-author guard).
    for (const b of batches) {
      expect(b.some(isUserCreate) && b.some((c) => !isUserCreate(c))).toBe(false)
    }
    // Every User create leaves before the first clinical change, across the whole cycle.
    const flat = batches.flat()
    const lastUser = flat.map(isUserCreate).lastIndexOf(true)
    const firstClinical = flat.findIndex((c) => !isUserCreate(c))
    expect(lastUser).toBeGreaterThanOrEqual(0)
    expect(lastUser).toBeLessThan(firstClinical)
  })
})

/**
 * Byte-capped batching: a count batch of large sealed records can exceed the server's
 * maxPushBodyBytes; without a byte cap the same over-limit body is reselected every cycle (413) and
 * the outbox never drains. `packChangesUnderBudget` carves a body that fits and defers the rest;
 * a lone change bigger than the whole budget is quarantined so it cannot freeze the queue.
 */
describe('packChangesUnderBudget — keep a push body under the server cap', () => {
  // A wire change whose JSON serializes to ~`bytes`; only `seq`/`patch` matter to the packer.
  const mk = (seq: number, bytes: number): { entry: ReadyChange; wire: WireChange } => ({
    entry: { seq, changeId: `c${seq}`, attemptCount: 0 } as unknown as ReadyChange,
    wire: { patch: { blob: 'x'.repeat(bytes) } } as unknown as WireChange,
  })

  it('keeps everything when the whole batch fits', () => {
    const items = [mk(1, 100_000), mk(2, 100_000), mk(3, 100_000)]
    const packed = packChangesUnderBudget(
      items.map((i) => i.entry),
      items.map((i) => i.wire),
    )
    expect(packed.send.map((e) => e.seq)).toEqual([1, 2, 3])
    expect(packed.defer).toHaveLength(0)
    expect(packed.oversized).toHaveLength(0)
  })

  it('sends a prefix and defers the rest (in seq order) when the batch is over budget', () => {
    const big = SYNC_LIMITS.maxPushBodyBytes // each change alone is under budget, two are not
    const items = [mk(1, big - 200_000), mk(2, big - 200_000), mk(3, 10)]
    const packed = packChangesUnderBudget(
      items.map((i) => i.entry),
      items.map((i) => i.wire),
    )
    expect(packed.send.map((e) => e.seq)).toEqual([1]) // only the first fits
    expect(packed.defer.map((e) => e.seq)).toEqual([2, 3]) // the rest stay for the next batch
    expect(packed.oversized).toHaveLength(0)
  })

  it('quarantines a lone change bigger than the whole budget, still sends the others', () => {
    const items = [mk(1, SYNC_LIMITS.maxPushBodyBytes + 500_000), mk(2, 10), mk(3, 10)]
    const packed = packChangesUnderBudget(
      items.map((i) => i.entry),
      items.map((i) => i.wire),
    )
    expect(packed.oversized.map((e) => e.seq)).toEqual([1])
    expect(packed.send.map((e) => e.seq)).toEqual([2, 3])
    expect(packed.defer).toHaveLength(0)
  })
})
