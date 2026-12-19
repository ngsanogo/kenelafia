// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { KenelafiaDB } from '@/repo/db/schema'

vi.mock('@/repo/outbox', () => ({
  pendingSyncCount: vi.fn(),
  reviewSyncCount: vi.fn(),
}))
vi.mock('./enroll', () => ({
  checkSyncHealth: vi.fn(),
  enrollDevice: vi.fn(),
}))
vi.mock('./config', async () => {
  const actual = await vi.importActual<typeof import('./config')>('./config')
  return { ...actual, loadSyncToken: vi.fn() }
})
// The key vault publication has its own suite; here the cycle is the subject.
vi.mock('@/auth/keyVaultSync', () => ({ publishPendingKeyVault: vi.fn(async () => {}) }))
vi.mock('./syncNow', () => ({
  syncNow: vi.fn(),
}))
vi.mock('./push', () => ({
  fetchSyncStatus: vi.fn().mockResolvedValue({
    siteId: 's1',
    reviewCount: 0,
    entityCounts: {},
    lastSyncAt: null,
    serverTime: new Date().toISOString(),
  }),
}))
vi.mock('./personSessionRenewal', async () => {
  const actual = await vi.importActual<typeof import('./personSessionRenewal')>('./personSessionRenewal')
  return { ...actual, renewPersonSessionIfDue: vi.fn(async () => ({ outcome: 'absent' })) }
})
// Only `readDivergence` is stubbed; `ServerDivergenceError` must stay the real class, since the
// engine distinguishes it with `instanceof` and a lookalike would let the test pass against an
// engine that no longer recognises it.
vi.mock('./serverIdentity', async () => {
  const actual = await vi.importActual<typeof import('./serverIdentity')>('./serverIdentity')
  return { ...actual, readDivergence: vi.fn(), resumeAfterServerRollback: vi.fn() }
})

import { pendingSyncCount, reviewSyncCount } from '@/repo/outbox'
import { onTelemetryEvent, type TelemetryEvent } from '@/core/observability'
import { checkSyncHealth, enrollDevice } from './enroll'
import {
  clearPersonSession,
  loadSyncToken,
  savePersonSession,
  SyncHttpError,
  SyncTimeoutError,
} from './config'
import { syncNow } from './syncNow'
import { fetchSyncStatus } from './push'
import { renewPersonSessionIfDue } from './personSessionRenewal'
import type { SyncReport } from './syncNow'
import {
  NoServerRollbackError,
  readDivergence,
  resumeAfterServerRollback,
  ServerDivergenceError,
} from './serverIdentity'
import { SyncEngine, ensureServerEnrollment, DEFAULT_ONLINE_DEBOUNCE_MS } from './engine'
import { SYNC_CIRCUIT_FAILURE_THRESHOLD } from './constants'
import { SYNC_APPLIED_EVENT } from './syncApplied'
import { PROMPT_SYNC_DELAY_MS, requestPromptSync } from './promptSync'

const db = {} as KenelafiaDB

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  vi.mocked(pendingSyncCount).mockResolvedValue(0)
  vi.mocked(reviewSyncCount).mockResolvedValue(0)
  vi.mocked(loadSyncToken).mockReturnValue('token-abc')
  vi.mocked(checkSyncHealth).mockResolvedValue(true)
  vi.mocked(syncNow).mockResolvedValue({
    push: { pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 },
    pull: {
      types: [],
      fetched: 0,
      applied: 0,
      skipped: 0,
      held: 0,
      incompatible: 0,
      usernameRenames: [],
      purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
    },
    auditPushed: 0,
    auditFailed: false,
    telemetryPushed: 0,
    changelogPurged: 0,
    attachments: {
      uploadsAttempted: 0,
      uploadsCompleted: 0,
      downloadsAttempted: 0,
      downloadsCompleted: 0,
      errors: 0,
    },
  })
  vi.mocked(syncNow).mockClear()
  // Cleared here, not in the assertion, so call isolation holds for every test that checks
  // enrollDevice was not called.
  vi.mocked(enrollDevice).mockClear()
  vi.mocked(readDivergence).mockResolvedValue(null)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SyncEngine', () => {
  it('syncs on startup when enrolled and the server is up', async () => {
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()
    expect(syncNow).toHaveBeenCalledTimes(1)
    expect(engine.getSnapshot().live).toBe(true)
    engine.stop()
  })

  it('offers the person session for renewal BEFORE the cycle that needs it', async () => {
    savePersonSession('jwt-live', 's1', Date.now() + 5 * 60_000)
    const order: string[] = []
    vi.mocked(renewPersonSessionIfDue).mockImplementationOnce(async () => {
      order.push('renew')
      return { outcome: 'renewed', expiresAt: Date.now() + 20 * 60_000 }
    })
    vi.mocked(syncNow).mockImplementationOnce(async (...args) => {
      order.push('sync')
      return vi.mocked(syncNow).getMockImplementation()!(...args)
    })
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()
    expect(order).toEqual(['renew', 'sync'])
    expect(vi.mocked(renewPersonSessionIfDue).mock.calls[0][0]).toBe('s1')
    engine.stop()
    clearPersonSession('s1')
  })

  it('treats a refused renewal like any lapsed person session: "sign in again", no device re-enrolment', async () => {
    savePersonSession('jwt-too-old', 's1', Date.now() + 60_000)
    vi.mocked(renewPersonSessionIfDue).mockResolvedValueOnce({
      outcome: 'refused',
      code: 'auth.reauthentication_required',
    })
    vi.mocked(syncNow).mockRejectedValueOnce(new SyncHttpError(401, 'auth.person_session_required'))
    const engine = new SyncEngine({
      db,
      siteId: 's1',
      deviceId: 'd1',
      site: { siteId: 's1', siteName: 'CSCOM', codePrefix: 'CSK' },
      device: { deviceId: 'd1' },
    })
    await engine.start()
    expect(engine.getSnapshot().lastError).toBe('auth.person_session_required')
    expect(enrollDevice).not.toHaveBeenCalled()
    expect(renewPersonSessionIfDue).toHaveBeenCalledOnce()
    engine.stop()
    clearPersonSession('s1')
  })

  it('skips syncing when there is no token', async () => {
    vi.mocked(loadSyncToken).mockReturnValue(null)
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()
    expect(syncNow).not.toHaveBeenCalled()
    expect(engine.getSnapshot().enrolled).toBe(false)
    engine.stop()
  })

  it('refreshStatus reads the server review count so other workstations’ dead letters surface', async () => {
    vi.mocked(fetchSyncStatus).mockResolvedValueOnce({
      siteId: 's1',
      reviewCount: 4,
      entityCounts: {},
      lastSyncAt: null,
      serverTime: new Date().toISOString(),
    })
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.refreshStatus()
    expect(engine.getSnapshot().siteReviewCount).toBe(4)
    expect(fetchSyncStatus).toHaveBeenCalled()
  })

  it('asks syncNow to purge the acked changelog only on the first cycle of a session (#346)', async () => {
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start() // cycle 1
    await engine.sync({ quiet: true }) // cycle 2
    const calls = vi.mocked(syncNow).mock.calls
    expect(calls.length).toBeGreaterThanOrEqual(2)
    // 4th arg is the syncNow opts; the flag is true once, then false for the rest of the session.
    expect(calls[0][3]?.purgeChangelog).toBe(true)
    expect(calls[1][3]?.purgeChangelog).toBe(false)
    engine.stop()
  })

  it('syncs when the network comes back, after the debounce', async () => {
    vi.useFakeTimers()
    // Deterministic jitter: withJitter(base, 0.2) with random=0 → base * 0.8.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const engine = new SyncEngine({
      db,
      siteId: 's1',
      deviceId: 'd1',
      onlineDebounceMs: DEFAULT_ONLINE_DEBOUNCE_MS,
    })
    await engine.start()
    vi.mocked(syncNow).mockClear()

    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    window.dispatchEvent(new Event('offline'))
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    window.dispatchEvent(new Event('online'))
    expect(syncNow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(Math.floor(DEFAULT_ONLINE_DEBOUNCE_MS * 0.8))
    expect(syncNow).toHaveBeenCalledTimes(1)
    engine.stop()
  })

  it('runs a cycle within half a second when a screen asks for one, and stops listening once stopped (ETB-04)', async () => {
    vi.useFakeTimers()
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()
    vi.mocked(syncNow).mockClear()

    requestPromptSync()
    expect(syncNow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PROMPT_SYNC_DELAY_MS)
    expect(syncNow).toHaveBeenCalledTimes(1)

    engine.stop()
    vi.mocked(syncNow).mockClear()
    requestPromptSync()
    await vi.advanceTimersByTimeAsync(PROMPT_SYNC_DELAY_MS * 2)
    expect(syncNow).not.toHaveBeenCalled()
  })

  it('carries the clock skew a cycle measured, and keeps it through a cycle that measured none (OFF-08)', async () => {
    const base = await vi.mocked(syncNow).getMockImplementation()?.(db, 's1', 'd1', {})
    const measured = {
      ...(base as SyncReport),
      pull: { ...(base as SyncReport).pull, clockSkewMs: -7_200_000 },
    }
    vi.mocked(syncNow).mockResolvedValueOnce(measured)
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()
    expect(engine.getSnapshot().clockSkewMs).toBe(-7_200_000)

    vi.mocked(syncNow).mockResolvedValueOnce(base as SyncReport)
    await engine.sync()
    expect(engine.getSnapshot().clockSkewMs).toBe(-7_200_000)
    engine.stop()
  })

  it('notifies subscribers on every change', async () => {
    const seen: boolean[] = []
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    engine.subscribe((s) => seen.push(s.live))
    await engine.start()
    engine.stop()
    expect(seen.length).toBeGreaterThan(1)
    expect(seen.at(-1)).toBe(true)
  })

  it('pauses automatic sync (no 403 flood) and reports ONCE when a pull is fully forbidden', async () => {
    // A role-less device: every entity type comes back forbidden.
    const forbiddenType = (entityType: string) => ({
      entityType: entityType as never,
      fetched: 0,
      applied: 0,
      skipped: 0,
      held: 0,
      incompatible: 0,
      usernameRenames: [],
      purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
      forbidden: true,
    })
    const fullyForbidden: SyncReport = {
      push: { pushed: 0, acked: 0, errors: 0, review: 0, skipped: 0 },
      pull: {
        types: [forbiddenType('Patient'), forbiddenType('Encounter')],
        fetched: 0,
        applied: 0,
        skipped: 0,
        held: 0,
        incompatible: 0,
        usernameRenames: [],
        purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
      },
      auditPushed: 0,
      auditFailed: false,
      telemetryPushed: 0,
      changelogPurged: 0,
      attachments: {
        uploadsAttempted: 0,
        uploadsCompleted: 0,
        downloadsAttempted: 0,
        downloadsCompleted: 0,
        errors: 0,
      },
    }
    vi.mocked(syncNow).mockResolvedValue(fullyForbidden)

    const events: TelemetryEvent[] = []
    const off = onTelemetryEvent((e) => events.push(e))

    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start() // first sync runs, comes back forbidden → flag set + one report
    expect(syncNow).toHaveBeenCalledTimes(1)
    expect(events.filter((e) => e.code === 'sync.forbidden')).toHaveLength(1)

    // A subsequent automatic (quiet) sync is skipped — this is what stops the per-interval flood.
    await engine.sync({ quiet: true })
    expect(syncNow).toHaveBeenCalledTimes(1)

    // A manual sync (not quiet) still retries — the user can force it after fixing the role.
    await engine.sync({ quiet: false })
    expect(syncNow).toHaveBeenCalledTimes(2)
    // Still forbidden → still only one report (no duplicate spam).
    expect(events.filter((e) => e.code === 'sync.forbidden')).toHaveLength(1)

    off()
    engine.stop()
  })
})

describe('ensureServerEnrollment', () => {
  it('returns already when a token is present', async () => {
    vi.mocked(loadSyncToken).mockReturnValue('tok')
    const r = await ensureServerEnrollment(
      { siteId: 's', siteName: 'Site', codePrefix: 'STE' },
      { deviceId: 'd' },
    )
    expect(r).toBe('already')
    expect(enrollDevice).not.toHaveBeenCalled()
  })

  it('enrolls when the server is reachable', async () => {
    vi.mocked(loadSyncToken).mockReturnValue(null)
    vi.mocked(checkSyncHealth).mockResolvedValue(true)
    vi.mocked(enrollDevice).mockResolvedValue({
      token: 'new',
      deviceId: 'd',
      siteId: 's',
      enrolledAt: '2026-01-01T00:00:00.000Z',
    })
    const r = await ensureServerEnrollment(
      { siteId: 's', siteName: 'Site', codePrefix: 'STE' },
      { deviceId: 'd' },
    )
    expect(r).toBe('enrolled')
  })
})

/**
 * Server divergence: the engine must stop, not repair. Re-enrolling after a 401 and syncing
 * against a wiped or replaced server would report success while the workstation held the only
 * copy of its clinical data.
 */
describe('SyncEngine — server divergence', () => {
  it('records the divergence and does NOT try to re-enrol', async () => {
    vi.mocked(syncNow).mockRejectedValueOnce(new ServerDivergenceError('replaced'))
    const engine = new SyncEngine({
      db,
      siteId: 's1',
      deviceId: 'd1',
      site: { siteId: 's1', siteName: 'CSCOM', codePrefix: 'CSK' },
      device: { deviceId: 'd1' },
    })
    await engine.start()

    expect(engine.getSnapshot().divergence).toBe('replaced')
    expect(enrollDevice).not.toHaveBeenCalled()
    // And it is not dressed up as a retryable error, which would offer the operator a Retry button.
    expect(engine.getSnapshot().lastError).toBeNull()
    engine.stop()
  })

  it('refuses even a MANUAL sync once diverged', async () => {
    vi.mocked(syncNow).mockRejectedValueOnce(new ServerDivergenceError('rollback'))
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()
    expect(engine.getSnapshot().divergence).toBe('rollback')

    vi.mocked(syncNow).mockClear()
    // `quiet: false` is the operator pressing "Synchroniser maintenant". A forbidden pull would
    // retry here; a divergence must not — a retry that "works" is the silent overwrite itself.
    expect(await engine.sync({ quiet: false })).toBeNull()
    expect(syncNow).not.toHaveBeenCalled()
    engine.stop()
  })

  it('reloads a divergence established before the page was refreshed', async () => {
    // The operator's first instinct is to reload. That must not re-arm the sync.
    vi.mocked(readDivergence).mockResolvedValue('rollback')
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()

    expect(engine.getSnapshot().divergence).toBe('rollback')
    expect(syncNow).not.toHaveBeenCalled()
    engine.stop()
  })

  it('hands the verdict to the divergence hook when one is configured', async () => {
    vi.mocked(syncNow).mockRejectedValueOnce(new ServerDivergenceError('replaced'))
    const onDivergence = vi.fn()
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1', onDivergence })
    await engine.start()

    expect(onDivergence).toHaveBeenCalledWith('replaced')
    engine.stop()
  })

  it('syncs again once the data was sent back to a restored server', async () => {
    vi.mocked(readDivergence).mockResolvedValue('rollback')
    vi.mocked(resumeAfterServerRollback).mockResolvedValueOnce({ resent: 3 })
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()

    await engine.resumeAfterRollback()

    expect(engine.getSnapshot().divergence).toBeNull()
    expect(syncNow).toHaveBeenCalledOnce()
    engine.stop()
  })

  it('stays stopped when the server refuses to be resumed', async () => {
    vi.mocked(readDivergence).mockResolvedValue('rollback')
    vi.mocked(resumeAfterServerRollback).mockRejectedValueOnce(new NoServerRollbackError())
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()

    await expect(engine.resumeAfterRollback()).rejects.toBeInstanceOf(NoServerRollbackError)

    expect(engine.getSnapshot().divergence).toBe('rollback')
    expect(syncNow).not.toHaveBeenCalled()
    engine.stop()
  })

  it('leaves the hook unset in the default configuration — stopping IS the default', async () => {
    vi.mocked(syncNow).mockRejectedValueOnce(new ServerDivergenceError('rollback'))
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await expect(engine.start()).resolves.toBeUndefined()
    expect(engine.getSnapshot().divergence).toBe('rollback')
    engine.stop()
  })
})

describe('SyncEngine — transport circuit', () => {
  it('opens the quiet-sync circuit after consecutive push/pull failures even when /health is up', async () => {
    // Health stays green; only the sync transport fails: the circuit must count push/pull
    // failures too, or a half-broken API would thrash every interval.
    vi.mocked(checkSyncHealth).mockResolvedValue(true)
    vi.mocked(syncNow).mockRejectedValue(new SyncTimeoutError(45_000))

    const engine = new SyncEngine({
      db,
      siteId: 's1',
      deviceId: 'd1',
      intervalActiveMs: 60_000,
      intervalIdleMs: 60_000,
    })
    await engine.start()
    // start() already ran one quiet sync (failure #1). Drive more until threshold.
    for (let i = 1; i < SYNC_CIRCUIT_FAILURE_THRESHOLD; i++) {
      await engine.sync({ quiet: true })
    }
    const callsAfterOpen = vi.mocked(syncNow).mock.calls.length
    // Quiet sync must now skip without calling syncNow again.
    expect(await engine.sync({ quiet: true })).toBeNull()
    expect(vi.mocked(syncNow).mock.calls.length).toBe(callsAfterOpen)
    engine.stop()
  })
})

describe('SyncEngine — soft partial failure', () => {
  it('sets lastError sync_partial and leaves lastSuccessAt unchanged when push.errors > 0', async () => {
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()
    const priorSuccess = engine.getSnapshot().lastSuccessAt
    expect(priorSuccess).not.toBeNull()
    expect(engine.getSnapshot().lastError).toBeNull()

    vi.mocked(syncNow).mockResolvedValueOnce({
      push: { pushed: 2, acked: 1, errors: 1, review: 0, skipped: 0 },
      pull: {
        types: [],
        fetched: 0,
        applied: 0,
        skipped: 0,
        held: 0,
        incompatible: 0,
        usernameRenames: [],
        purged: { deleted: 0, absent: 0, unknownKind: 0, cursor: 0 },
      },
      auditPushed: 0,
      auditFailed: false,
      telemetryPushed: 0,
      changelogPurged: 0,
      attachments: {
        uploadsAttempted: 0,
        uploadsCompleted: 0,
        downloadsAttempted: 0,
        downloadsCompleted: 0,
        errors: 0,
      },
    })
    await engine.sync({ quiet: true })
    const snap = engine.getSnapshot()
    expect(snap.lastError).toBe('sync_partial')
    expect(snap.lastSuccessAt).toBe(priorSuccess)
    engine.stop()
  })
})

describe('SyncEngine — sync-applied refresh signal (#307)', () => {
  // A full report with the fields the signal reads overridden.
  function reportWith(over: {
    applied?: number
    deleted?: number
    pushErrors?: number
    uploaded?: number
    downloaded?: number
    documentErrors?: number
  }): SyncReport {
    return {
      push: { pushed: 0, acked: 0, errors: over.pushErrors ?? 0, review: 0, skipped: 0 },
      pull: {
        types: [],
        fetched: 0,
        applied: over.applied ?? 0,
        skipped: 0,
        held: 0,
        incompatible: 0,
        usernameRenames: [],
        purged: { deleted: over.deleted ?? 0, absent: 0, unknownKind: 0, cursor: 0 },
      },
      auditPushed: 0,
      auditFailed: false,
      telemetryPushed: 0,
      changelogPurged: 0,
      attachments: {
        uploadsAttempted: over.uploaded ?? 0,
        uploadsCompleted: over.uploaded ?? 0,
        downloadsAttempted: over.downloaded ?? 0,
        downloadsCompleted: over.downloaded ?? 0,
        errors: over.documentErrors ?? 0,
      },
    }
  }

  // Runs one cycle (the initial sync on start) and reports whether the refresh signal fired, on both
  // channels: the `sync.applied` telemetry counter and the `kenelafia:sync-applied` window event.
  async function runCycle(report: SyncReport): Promise<{
    telemetry: number
    completed: number
    partial: number
    refreshes: number
    lastError: string | null
  }> {
    vi.mocked(syncNow).mockResolvedValue(report)
    const events: TelemetryEvent[] = []
    const off = onTelemetryEvent((e) => events.push(e))
    let refreshes = 0
    const onRefresh = (): void => {
      refreshes += 1
    }
    window.addEventListener(SYNC_APPLIED_EVENT, onRefresh)
    const engine = new SyncEngine({ db, siteId: 's1', deviceId: 'd1' })
    await engine.start()
    const lastError = engine.getSnapshot().lastError
    engine.stop()
    window.removeEventListener(SYNC_APPLIED_EVENT, onRefresh)
    off()
    const count = (code: string): number => events.filter((e) => e.code === code).length
    return {
      telemetry: count('sync.applied'),
      completed: count('sync.completed'),
      partial: count('sync.partial'),
      refreshes,
      lastError,
    }
  }

  it('fires (telemetry + refresh event) when a pull applied peer rows', async () => {
    const r = await runCycle(reportWith({ applied: 3 }))
    expect(r.telemetry).toBe(1)
    expect(r.refreshes).toBe(1)
  })

  it('fires when a purge deleted an erased entity, even with no rows applied', async () => {
    const r = await runCycle(reportWith({ applied: 0, deleted: 2 }))
    expect(r.refreshes).toBe(1)
  })

  it('refreshes screens, without counting a pull, when attachment bytes went up or came down', async () => {
    const up = await runCycle(reportWith({ uploaded: 1 }))
    const down = await runCycle(reportWith({ downloaded: 1 }))

    expect(up).toMatchObject({ refreshes: 1, telemetry: 0 })
    expect(down).toMatchObject({ refreshes: 1, telemetry: 0 })
  })

  it('does NOT fire on a cycle that changed nothing locally', async () => {
    const r = await runCycle(reportWith({ applied: 0, deleted: 0 }))
    expect(r.telemetry).toBe(0)
    expect(r.refreshes).toBe(0)
  })

  it('fires on a PARTIAL-failure cycle that still applied peer rows — keyed off the pull, not lastSuccessAt', async () => {
    const r = await runCycle(reportWith({ applied: 2, pushErrors: 1 }))
    // The point of keying off `report.pull` rather than `lastSuccessAt`: a partial cycle withholds
    // the success timestamp, yet its pull may have applied a peer's row the agenda must reflect.
    expect(r.lastError).toBe('sync_partial')
    expect(r.refreshes).toBe(1)
  })

  // The sync-outcome class counter: exactly one of completed/partial per non-throwing cycle, so
  // completed + partial + (thrown failures) partitions every cycle into a computable health rate.
  it('counts a clean cycle as sync.completed (and never sync.partial)', async () => {
    const r = await runCycle(reportWith({ applied: 0, deleted: 0 }))
    expect([r.completed, r.partial]).toEqual([1, 0])
    expect(r.lastError).toBeNull()
  })

  it('keeps documents still to transfer as their own state, not an incomplete sync of the record', async () => {
    const r = await runCycle(reportWith({ applied: 1, documentErrors: 3 }))
    expect(r.lastError).toBeNull()
    // Still not a clean cycle: the documents did not all move.
    expect([r.completed, r.partial]).toEqual([0, 1])
  })

  it('counts a soft-failed cycle as sync.partial (and never sync.completed)', async () => {
    const r = await runCycle(reportWith({ applied: 1, pushErrors: 1 }))
    expect([r.completed, r.partial]).toEqual([0, 1])
    expect(r.lastError).toBe('sync_partial')
  })
})
