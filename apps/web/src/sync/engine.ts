import type { KenelafiaDB } from '@/repo/db/schema'
import { pendingSyncCount, reviewSyncCount } from '@/repo/outbox'
import { reportEvent } from '@/core/observability'
import { emitSyncApplied } from './syncApplied'
import { checkSyncHealth, enrollDevice } from './enroll'
import {
  loadSyncToken,
  SyncTimeoutError,
  SyncHttpError,
  clearSyncToken,
  clearPersonSession,
  loadPersonSession,
  type SyncClientOptions,
} from './config'
import { syncNow, type SyncReport } from './syncNow'
import { publishPendingKeyVault } from '@/auth/keyVaultSync'
import { PERSON_SESSION_REFUSALS, renewPersonSessionIfDue } from './personSessionRenewal'
import { syncCycleOutcome } from './syncCycleOutcome'
import { PROMPT_SYNC_DELAY_MS, PROMPT_SYNC_EVENT } from './promptSync'
import { readDivergence, resumeAfterServerRollback, ServerDivergenceError } from './serverIdentity'
import type { DivergenceVerdict, SyncStatusResponse } from '@kenelafia/api-contract'
import { fetchSyncStatus } from './push'
import {
  SYNC_INTERVAL_ACTIVE_MS,
  SYNC_INTERVAL_IDLE_MS,
  withJitter,
  SYNC_CIRCUIT_FAILURE_THRESHOLD,
  SYNC_CIRCUIT_COOLDOWN_MS,
} from './constants'
import type { KeyProvider } from '@/repo/keyProvider'
import type { ReadGuard } from '@/auth/readGuard'

/** Delay after `online` before syncing (avoids false positives). */
export const DEFAULT_ONLINE_DEBOUNCE_MS = 2_000

type SyncEnginePhase = 'idle' | 'syncing'

/** Server reachability (health check). */
type ServerReachability = 'unknown' | 'up' | 'down'

/**
 * Observable sync engine snapshot — client SSOT for UI and tests.
 * No patient data; counters and timestamps only.
 */
export interface SyncEngineSnapshot {
  browserOnline: boolean
  serverReachability: ServerReachability
  /** Browser online and server reachable. */
  live: boolean
  enrolled: boolean
  pendingCount: number
  /** Local outbox entries in `review` (this device). */
  reviewCount: number
  /**
   * Server-side `sync_review` count for the whole site (last successful status read).
   * May exceed {@link reviewCount} when another workstation produced the dead letter.
   */
  siteReviewCount: number
  phase: SyncEnginePhase
  lastSuccessAt: string | null
  lastError: string | null
  /**
   * Attachment blob failures from the last completed sync cycle (0 when none / never synced).
   * Metadata sync can succeed while X-rays stay pending — surface this separately from lastError.
   */
  lastAttachmentErrors: number
  /**
   * Set when the server is no longer the instance this workstation acked its changes to.
   * Not an error and never presented as one: retrying cannot fix it, and offering a Retry button
   * would invite the one gesture that makes it worse. Sync stays stopped until a human resolves it.
   */
  divergence: DivergenceVerdict | null
  /**
   * This workstation's clock against the server's, as of the last cycle that measured it: positive
   * ahead, negative behind. Null until measured.
   */
  clockSkewMs?: number | null
}

export interface SyncEngineConfig {
  db: KenelafiaDB
  siteId: string
  deviceId: string
  /** Metadata for auto device enrollment when server becomes reachable. */
  site?: SyncEngineSiteInfo
  device?: SyncEngineDeviceInfo
  autoEnroll?: boolean
  intervalActiveMs?: number
  intervalIdleMs?: number
  onlineDebounceMs?: number
  syncOpts?: SyncClientOptions
  keyProvider?: KeyProvider
  /**
   * Read guard of the runtime. Attachment sync reads `attachments`/`users`, which are permission-
   * bearing: without this it would fail for any role lacking clinical:read (a cashier's open tab
   * would stall every scan upload). See ATTACHMENT_SYNC_SCOPE in attachmentSync.ts.
   */
  readGuard?: ReadGuard
  /** When true, automatic sync is skipped (session locked). */
  paused?: () => boolean
  /**
   * Called once when a server divergence is first detected.
   *
   * Optional: production does not pass it, since the engine's own answer is to stop and let a
   * human decide. It exists so the demo bundle can wire its own response (discard and rebuild)
   * without the engine knowing anything about the demo.
   */
  onDivergence?: (verdict: DivergenceVerdict) => Promise<void> | void
}

export interface SyncEngineSiteInfo {
  siteId: string
  siteName: string
  codePrefix: string
}

export interface SyncEngineDeviceInfo {
  deviceId: string
  label?: string
}

/** Human review needed anywhere on the site — max of local dead letters and server queue. */
export function syncReviewQueueTotal(
  sync: Pick<SyncEngineSnapshot, 'reviewCount' | 'siteReviewCount'>,
): number {
  return Math.max(sync.reviewCount, sync.siteReviewCount)
}

function emptySnapshot(): SyncEngineSnapshot {
  return {
    browserOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
    serverReachability: 'unknown',
    live: false,
    enrolled: false,
    pendingCount: 0,
    reviewCount: 0,
    siteReviewCount: 0,
    phase: 'idle',
    lastSuccessAt: null,
    lastError: null,
    lastAttachmentErrors: 0,
    divergence: null,
    clockSkewMs: null,
  }
}

function syncErrorMessage(err: unknown): string {
  if (err instanceof SyncTimeoutError) return 'sync_timeout'
  // The problem code, not the message: `lastError` is a machine token the UI maps to a sentence
  // (`syncErrorMessage.ts`), and the person-session banner action keys off the exact code.
  if (err instanceof SyncHttpError) return err.code
  if (err instanceof Error) return err.message
  return String(err)
}

function isPersonSessionAuthError(err: unknown): boolean {
  return err instanceof SyncHttpError && PERSON_SESSION_REFUSALS.has(err.code)
}

function isRecoverableSyncAuthError(err: unknown): boolean {
  if (!(err instanceof SyncHttpError)) return false
  // Person-session failures need a facility re-login (password), not device re-enrolment.
  if (isPersonSessionAuthError(err)) return false
  if (err.status === 401) return true
  return err.code === 'site_mismatch' || err.code === 'device_mismatch' || err.code === 'invalid_token'
}

function syncOptsFor(config: SyncEngineConfig): SyncClientOptions {
  return { ...config.syncOpts, siteId: config.siteId }
}

/**
 * Automatic sync engine — client orchestration SSOT.
 *
 * Triggers: startup, network restore (debounced), adaptive interval, tab visibility.
 * One sync at a time; concurrent calls are ignored (idempotent).
 */
export class SyncEngine {
  private snapshot: SyncEngineSnapshot = emptySnapshot()
  private listeners = new Set<(s: SyncEngineSnapshot) => void>()
  private stopped = true
  private syncing = false
  /** Set once a pull comes back entirely forbidden (role-less device): pauses automatic sync. */
  private pullFullyForbidden = false
  /**
   * Set once the acked-changeLog purge has run this session. The purge only deletes rows past a
   * 7-day retention, so running it every cycle would re-scan the whole acked set for nothing; once
   * per session is enough. Reset in `start()` so a fresh session tidies up again.
   */
  private changelogPurged = false
  /** Set once a pull refuses newer-shaped records, so the event is reported once, not every cycle. */
  private pullSchemaIncompatible = false
  /** Consecutive transport failures (health probe or push/pull) — opens a cooldown circuit. */
  private consecutiveTransportFailures = 0
  /** Epoch ms until which quiet sync is skipped (circuit open). 0 = closed. */
  private circuitOpenUntilMs = 0
  private circuitOpenReported = false
  private nextSyncTimer: ReturnType<typeof setTimeout> | null = null
  private onlineTimer: ReturnType<typeof setTimeout> | null = null
  private readonly intervalActiveMs: number
  private readonly intervalIdleMs: number
  private readonly onlineDebounceMs: number
  private readonly syncOpts: SyncClientOptions

  private onOnline = () => this.handleBrowserOnline()
  /** A screen asked for its write to reach the server now (`promptSync.ts`): the next cycle comes early. */
  private onPromptSync = () => this.scheduleNextSync(PROMPT_SYNC_DELAY_MS)
  private onOffline = () => this.handleBrowserOffline()
  private onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void this.refreshStatus().catch((err) => {
        reportEvent('error.rejection', { errorName: err instanceof Error ? err.name : 'Error' })
      })
      void this.sync({ quiet: true }).catch((err) => {
        reportEvent('error.rejection', { errorName: err instanceof Error ? err.name : 'Error' })
      })
    }
  }

  constructor(private readonly config: SyncEngineConfig) {
    this.intervalActiveMs = config.intervalActiveMs ?? SYNC_INTERVAL_ACTIVE_MS
    this.intervalIdleMs = config.intervalIdleMs ?? SYNC_INTERVAL_IDLE_MS
    this.onlineDebounceMs = config.onlineDebounceMs ?? DEFAULT_ONLINE_DEBOUNCE_MS
    this.syncOpts = syncOptsFor(config)
  }

  getSnapshot(): SyncEngineSnapshot {
    return this.snapshot
  }

  /**
   * The way out of a `rollback` divergence: send again everything this workstation still
   * holds, pull everything again, then sync. Pressed by a person who may administer sync, from the
   * divergence banner; throws `NoServerRollbackError` when the server no longer reports that
   * rollback, and leaves the divergence in place.
   */
  async resumeAfterRollback(): Promise<SyncReport | null> {
    await resumeAfterServerRollback(this.config.db, this.syncOpts)
    this.patch({ divergence: null, lastError: null })
    return this.sync({ quiet: false })
  }

  subscribe(listener: (s: SyncEngineSnapshot) => void): () => void {
    this.listeners.add(listener)
    listener(this.snapshot)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const l of this.listeners) l(this.snapshot)
  }

  private patch(partial: Partial<SyncEngineSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...partial }
    this.emit()
  }

  private recomputeLive(): void {
    const live =
      this.snapshot.browserOnline && this.snapshot.serverReachability === 'up' && this.snapshot.enrolled
    this.patch({ live })
  }

  private nextIntervalMs(): number {
    const base = this.snapshot.pendingCount > 0 ? this.intervalActiveMs : this.intervalIdleMs
    return withJitter(base)
  }

  private noteTransportFailure(): void {
    this.consecutiveTransportFailures += 1
    if (this.consecutiveTransportFailures < SYNC_CIRCUIT_FAILURE_THRESHOLD) return
    this.circuitOpenUntilMs = Date.now() + SYNC_CIRCUIT_COOLDOWN_MS
    if (!this.circuitOpenReported) {
      this.circuitOpenReported = true
      reportEvent('sync.pull_failed', { errorName: 'NetworkError' })
    }
  }

  private noteTransportSuccess(): void {
    this.consecutiveTransportFailures = 0
    this.circuitOpenUntilMs = 0
    this.circuitOpenReported = false
  }

  /** Quiet sync skips while the circuit is open; a manual sync still probes. */
  private isCircuitOpen(quiet: boolean | undefined): boolean {
    if (this.circuitOpenUntilMs <= 0) return false
    if (Date.now() >= this.circuitOpenUntilMs) {
      this.circuitOpenUntilMs = 0
      return false
    }
    return quiet === true
  }

  private scheduleNextSync(delayMs?: number): void {
    if (this.stopped || typeof window === 'undefined') return
    if (this.nextSyncTimer != null) clearTimeout(this.nextSyncTimer)
    const delay = delayMs ?? this.nextIntervalMs()
    this.nextSyncTimer = setTimeout(() => {
      this.nextSyncTimer = null
      void this.sync({ quiet: true })
        .catch((err) => {
          reportEvent('error.rejection', { errorName: err instanceof Error ? err.name : 'Error' })
        })
        .finally(() => this.scheduleNextSync())
    }, delay)
  }

  async start(): Promise<void> {
    if (!this.stopped) return
    this.stopped = false
    // A fresh session may carry a different role (a real login vs a previous anonymous device) —
    // give sync another chance rather than staying paused from a prior run.
    this.pullFullyForbidden = false
    // A fresh session tidies its acked outbox once (see the field's note).
    this.changelogPurged = false
    // A divergence, unlike the forbidden-pull flag above, is not cleared by a fresh session: it is
    // reloaded from the database, so reloading the page cannot silently re-arm sync against the
    // server that lost the data.
    this.patch({
      browserOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
      enrolled: loadSyncToken(this.config.siteId) !== null,
      divergence: await readDivergence(this.config.db),
    })
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline)
      window.addEventListener('offline', this.onOffline)
      window.addEventListener(PROMPT_SYNC_EVENT, this.onPromptSync)
      document.addEventListener('visibilitychange', this.onVisible)
    }
    try {
      await this.refreshStatus()
      await this.sync({ quiet: true })
    } catch {
      /* start is best-effort */
    }
    this.scheduleNextSync(this.nextIntervalMs())
  }

  stop(): void {
    this.stopped = true
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline)
      window.removeEventListener('offline', this.onOffline)
      window.removeEventListener(PROMPT_SYNC_EVENT, this.onPromptSync)
      document.removeEventListener('visibilitychange', this.onVisible)
    }
    if (this.nextSyncTimer != null) {
      clearTimeout(this.nextSyncTimer)
      this.nextSyncTimer = null
    }
    if (this.onlineTimer != null) {
      clearTimeout(this.onlineTimer)
      this.onlineTimer = null
    }
  }

  private handleBrowserOnline(): void {
    this.patch({ browserOnline: true })
    this.recomputeLive()
    if (this.onlineTimer != null) clearTimeout(this.onlineTimer)
    // Jitter the debounce so a building of tablets coming back from a power cut does not
    // all hit /health and /push within the same 2-second window.
    this.onlineTimer = setTimeout(() => {
      this.onlineTimer = null
      void this.refreshStatus()
        .then(() => this.sync({ quiet: true }))
        .catch((err) => {
          reportEvent('error.rejection', { errorName: err instanceof Error ? err.name : 'Error' })
        })
    }, withJitter(this.onlineDebounceMs))
  }

  private handleBrowserOffline(): void {
    if (this.onlineTimer != null) {
      clearTimeout(this.onlineTimer)
      this.onlineTimer = null
    }
    this.patch({ browserOnline: false, serverReachability: 'down', live: false })
  }

  /**
   * The screen was unlocked and the person proven to the server again: sync now, so what the lock
   * left on screen (a failed cycle, a lapsed session) clears at once instead of at the next interval.
   */
  async resume(): Promise<SyncReport | null> {
    await this.refreshStatus()
    return this.sync({ quiet: true })
  }

  /** Updates pending, enrolled and server health without push/pull. */
  async refreshStatus(): Promise<void> {
    // A locked screen holds no credential (the lock detaches them): asking the server anything —
    // or enrolling again because no token is found — is what the person did not do.
    if (this.config.paused?.()) return
    if (
      this.config.autoEnroll !== false &&
      this.config.site &&
      this.config.device &&
      !loadSyncToken(this.config.siteId)
    ) {
      await ensureServerEnrollment(this.config.site, this.config.device, this.syncOpts)
    }
    const [pendingCount, reviewCount, enrolled] = await Promise.all([
      pendingSyncCount(this.config.db),
      reviewSyncCount(this.config.db),
      Promise.resolve(loadSyncToken(this.config.siteId) !== null),
    ])
    // An offline browser cannot reach the server by definition — skip the probe. Declared without
    // an initializer since both branches assign it before use.
    let serverReachability: ServerReachability
    if (!this.snapshot.browserOnline) {
      serverReachability = 'down'
    } else {
      const up = await checkSyncHealth(this.syncOpts)
      if (up) this.noteTransportSuccess()
      else this.noteTransportFailure()
      serverReachability = up ? 'up' : 'down'
    }
    let siteReviewCount = enrolled ? this.snapshot.siteReviewCount : 0
    if (enrolled && serverReachability === 'up' && this.snapshot.browserOnline) {
      try {
        const status = (await fetchSyncStatus(this.syncOpts)) as SyncStatusResponse
        siteReviewCount = status.reviewCount
      } catch {
        // Keep the last successful read — fail closed on inflating the count, not on hiding a known queue.
      }
    }
    this.patch({ pendingCount, reviewCount, siteReviewCount, enrolled, serverReachability })
    this.recomputeLive()
  }

  /**
   * A pull that comes back entirely forbidden means this device's role may read nothing (typically
   * an anonymous, role-less enrolment). Left alone, automatic sync would re-request every entity
   * type each interval — a 403 flood. Flagged and reported once through client observability; a
   * manual sync or a fresh login/enrolment clears the flag and tries again.
   */
  private updateForbiddenState(report: SyncReport): void {
    const types = report.pull.types
    const fullyForbidden = types.length > 0 && types.every((t) => t.forbidden)
    if (fullyForbidden && !this.pullFullyForbidden) {
      this.pullFullyForbidden = true
      reportEvent('sync.forbidden')
    } else if (!fullyForbidden && this.pullFullyForbidden) {
      // Role or enrolment changed (some type is readable again) — resume automatic sync.
      this.pullFullyForbidden = false
    }
  }

  /**
   * Apply the snapshot patch after a sync cycle that did not throw.
   *
   * Soft failures (push/attachment/audit counters) must not stamp `lastSuccessAt` or clear
   * `lastError`, or the badge would read green on a cycle that didn't fully succeed. Transport
   * still worked, so the caller already called `noteTransportSuccess`.
   */
  private applySuccessfulCycle(
    report: SyncReport,
    pendingCount: number,
    reviewCount: number,
    extra: Partial<SyncEngineSnapshot> = {},
  ): void {
    const partial = syncCycleOutcome(report) === 'partial_failure'
    // Documents still to transfer are their own state (`lastAttachmentErrors`): the record itself
    // went through, and calling the whole sync incomplete would say what it is not.
    const recordsPartial = report.push.errors > 0 || report.auditFailed
    this.patch({
      ...extra,
      phase: 'idle',
      pendingCount,
      reviewCount,
      lastSuccessAt: partial ? this.snapshot.lastSuccessAt : new Date().toISOString(),
      lastError: recordsPartial ? 'sync_partial' : null,
      lastAttachmentErrors: report.attachments.errors,
      // A cycle whose summary carried no time keeps the last measure rather than forgetting it.
      clockSkewMs: report.pull.clockSkewMs ?? this.snapshot.clockSkewMs,
    })
    // Outcome class of a cycle that did not throw: clean vs soft-failed. A hard failure never
    // reaches here — it takes the throwing path (`sync.pull_failed`/`error.rejection`). Bare
    // counters, so completed/partial/failed together give a sync-health rate without any PHI.
    reportEvent(partial ? 'sync.partial' : 'sync.completed')
    if (report.attachments.errors > 0) {
      reportEvent('sync.attachment_failed')
    }
    // A pull that changed the local store — a peer's row applied, or an erased entity purged — is
    // what a screen showing peer-writable data must refetch on. Signalled off `report.pull` (a
    // monotonic per-cycle fact), not `lastSuccessAt`, since that timestamp does not advance on a
    // partial-failure cycle that may still have applied peer rows.
    const pulled = report.pull.applied > 0 || report.pull.purged.deleted > 0
    if (pulled) reportEvent('sync.applied')
    // An attachment whose bytes went up or came down changed its row too (its upload status, the
    // file now on this workstation): screens refetch, the pull counter does not move.
    const filesMoved =
      report.attachments.uploadsCompleted > 0 || report.attachments.downloadsCompleted > 0
    if (pulled || filesMoved) emitSyncApplied()
    this.recomputeLive()
  }

  /**
   * A pull that refuses records means a peer is publishing a shape this build cannot read. Unlike a
   * forbidden pull, no login, enrolment or retry fixes it: the workstation needs an application
   * update. Reported once per session, since the pull cursor already sits below the refused
   * records and would otherwise repeat every interval.
   *
   * Automatic sync is not paused: the refusal is per record, so stopping the whole engine over one
   * unreadable record would turn a partial gap into a total one.
   */
  private updateSchemaCompatibilityState(report: SyncReport): void {
    const incompatible = report.pull.incompatible > 0
    if (incompatible && !this.pullSchemaIncompatible) {
      this.pullSchemaIncompatible = true
      reportEvent('sync.schema_incompatible')
    } else if (!incompatible && this.pullSchemaIncompatible) {
      // The peer stopped publishing what we cannot read (or we were updated) — re-arm the report.
      this.pullSchemaIncompatible = false
    }
  }

  /**
   * Runs push+pull when conditions allow. Returns null if sync skipped
   * (already running, offline, not enrolled, or engine stopped).
   */
  async sync(opts: { quiet?: boolean } = {}): Promise<SyncReport | null> {
    if (this.stopped || this.syncing) return null
    if (this.config.paused?.()) return null
    // A role-less device would otherwise re-request every entity type each interval (see
    // updateForbiddenState). Automatic sync pauses; a manual sync (not quiet) still retries.
    if (this.pullFullyForbidden && opts.quiet) return null
    if (this.isCircuitOpen(opts.quiet)) return null
    /**
     * A divergence stops manual syncs too, unlike `pullFullyForbidden` above. A forbidden pull is a
     * state a fresh login can fix, so retrying is useful; a divergence means the server really is a
     * different one, so retrying would push this workstation's data at a stranger or pull a
     * stranger's state over it. The only way out is resolution (re-push, or discard-and-rebuild),
     * never repetition.
     */
    if (this.snapshot.divergence) return null
    if (!loadSyncToken(this.config.siteId)) return null
    if (typeof navigator !== 'undefined' && !navigator.onLine) return null

    const serverUp = await checkSyncHealth(this.syncOpts)
    if (!serverUp) {
      this.noteTransportFailure()
      this.patch({ serverReachability: 'down' })
      this.recomputeLive()
      return null
    }
    // Do not reset the circuit on health alone: /health can be green while /push fails. Success is
    // recorded only after a completed sync cycle (or a status-only health probe above).

    this.syncing = true
    this.patch({ phase: 'syncing', serverReachability: 'up' })
    this.recomputeLive()

    // Purge the acked outbox only on the first cycle of the session. Computed once so the
    // retry-after-reenrolment path below still purges if the first attempt threw before the purge.
    const purgeChangelog = !this.changelogPurged
    // Slide the person session before it lapses. Only an unlocked screen holds one, so
    // this never renews for an absent person. A refusal clears it, and the cycle below then fails
    // with `auth.person_session_required` — the "sign in again" state the UI already handles.
    if (loadPersonSession(this.config.siteId)) {
      await renewPersonSessionIfDue(this.config.siteId, this.syncOpts)
    }
    const runSync = async (): Promise<SyncReport> => {
      const report = await syncNow(this.config.db, this.config.siteId, this.config.deviceId, {
        ...this.syncOpts,
        keyProvider: this.config.keyProvider,
        readGuard: this.config.readGuard,
        purgeChangelog,
      })
      // Vault entries changed here (a member added, a password reset) reach the server.
      await publishPendingKeyVault(this.config.db, this.config.siteId)
      // syncNow ran to completion (its purge is its last step), so a further cycle need not repeat it.
      if (purgeChangelog) this.changelogPurged = true
      return report
    }

    try {
      const report = await runSync()
      this.noteTransportSuccess()
      this.updateForbiddenState(report)
      this.updateSchemaCompatibilityState(report)
      const [pendingCount, reviewCount] = await Promise.all([
        pendingSyncCount(this.config.db),
        reviewSyncCount(this.config.db),
      ])
      this.applySuccessfulCycle(report, pendingCount, reviewCount)
      return report
    } catch (err) {
      /**
       * Divergence is handled before the auth-recovery path, never through it: `ServerDivergenceError`
       * is not a `SyncHttpError`, so relying on `isRecoverableSyncAuthError` returning false for it
       * would leave the guarantee resting on an unstated type check. The recovery path below (clear
       * token, re-enrol, resync) would otherwise silently repair a divergence by syncing against
       * the wrong server and reporting success.
       *
       * Not written into `lastError` either: the divergence banner replaces the error banner, so the
       * operator is never offered "Retry" for something retrying cannot fix.
       */
      if (err instanceof ServerDivergenceError) {
        this.patch({ phase: 'idle', divergence: err.verdict, lastError: null })
        this.recomputeLive()
        await this.config.onDivergence?.(err.verdict)
        return null
      }
      if (isPersonSessionAuthError(err)) {
        // Clear the stale JWT and surface the code — the caregiver must sign in again to mint a
        // fresh person session. Re-enrolment cannot help: /enroll does not mint person JWTs.
        clearPersonSession(this.config.siteId)
        const msg = syncErrorMessage(err)
        this.patch({
          phase: 'idle',
          lastError: msg,
          enrolled: loadSyncToken(this.config.siteId) !== null,
        })
        this.recomputeLive()
        if (!opts.quiet) throw err
        return null
      }
      if (isRecoverableSyncAuthError(err) && this.config.site && this.config.device) {
        clearSyncToken(this.config.siteId)
        const enrolled = await ensureServerEnrollment(
          this.config.site,
          this.config.device,
          this.syncOpts,
        )
        if (enrolled === 'enrolled' || enrolled === 'already') {
          try {
            const report = await runSync()
            this.noteTransportSuccess()
            this.updateForbiddenState(report)
            this.updateSchemaCompatibilityState(report)
            const [pendingCount, reviewCount] = await Promise.all([
              pendingSyncCount(this.config.db),
              reviewSyncCount(this.config.db),
            ])
            this.applySuccessfulCycle(report, pendingCount, reviewCount, {
              enrolled: loadSyncToken(this.config.siteId) !== null,
            })
            return report
          } catch (retryErr) {
            if (retryErr instanceof SyncTimeoutError || retryErr instanceof SyncHttpError) {
              this.noteTransportFailure()
            }
            const msg = syncErrorMessage(retryErr)
            this.patch({
              phase: 'idle',
              lastError: msg,
              enrolled: loadSyncToken(this.config.siteId) !== null,
            })
            this.recomputeLive()
            if (!opts.quiet) throw retryErr
            return null
          }
        }
      }
      if (err instanceof SyncTimeoutError || err instanceof SyncHttpError) {
        this.noteTransportFailure()
      }
      const msg = syncErrorMessage(err)
      this.patch({ phase: 'idle', lastError: msg, enrolled: loadSyncToken(this.config.siteId) !== null })
      this.recomputeLive()
      if (!opts.quiet) throw err
      return null
    } finally {
      this.syncing = false
    }
  }
}

export type ServerEnrollmentOutcome = 'already' | 'enrolled' | 'offline' | 'failed'

/**
 * Registers this workstation on the central server when reachable.
 * Idempotent: re-running does not duplicate the local token.
 */
export async function ensureServerEnrollment(
  site: SyncEngineSiteInfo,
  device: SyncEngineDeviceInfo,
  opts: SyncClientOptions = {},
): Promise<ServerEnrollmentOutcome> {
  if (loadSyncToken(site.siteId)) return 'already'
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline'
  const up = await checkSyncHealth(opts)
  if (!up) return 'offline'
  try {
    await enrollDevice(
      {
        siteId: site.siteId,
        siteName: site.siteName,
        codePrefix: site.codePrefix,
        deviceId: device.deviceId,
        deviceLabel: device.label,
      },
      opts,
    )
    return 'enrolled'
  } catch {
    return 'failed'
  }
}
