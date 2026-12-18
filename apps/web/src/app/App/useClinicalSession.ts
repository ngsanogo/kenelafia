import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { loadActivePatients } from '@/repo/patientIndex'
import { resealJournals } from '@/repo/resealJournals'
import { DB_LIFECYCLE_EVENT, type DbLifecycleEvent } from '@/repo/db/schema'
import type { AuthenticatedSession, Session } from '@/auth/session'
import { sessionActor, sessionRights } from '@/auth/session'
import { createSearchAuditSink } from '@/repo/searchAudit'
import { logAccessBestEffort } from '@/repo/accessLog'
import { printAccessEvent, setPrintAuditSink } from '@/reports/printAudit'
import {
  clearTabSession,
  persistTabSession,
  restoreTabSession,
  siteRequiresUnlock,
} from '@/auth/tabSession'
import { SIGN_IN_SCOPE } from '@/auth/readGuard'
import {
  clearSyncToken,
  detachSyncTokens,
  loadPersonSession,
  loadSyncToken,
  reattachSyncTokens,
  type SyncTokenSnapshot,
} from '@/sync/config'
import { syncNow } from '@/sync/syncNow'
import { facilityLogout } from '@/api/facility'
import { useInactivityLock } from '@/ui/shell/useInactivityLock'
import { followPeerCharts } from '@/app/peerCharts'
import { beginDemoSeed } from '@/demo/demoSeedLatch'
import { demoFacilityByDbName } from '@/demo/config'
import { loadDemoBootstrap } from '@/demo/lazy'
import { reportEvent } from '@/core/observability'
import { userFacingError } from '@/ui/common/errorMessage'
import { logFailure } from '@/telemetry/consoleSafe'
import { documentTitle } from '@/ui/shell/useDocumentTitle'
import type { EntryIntent } from '@/ecosystem/entryIntent'
import { demoBootstrap, type ClinicalBootState } from './useClinicalBoot'

/** Pre-lock warning after this much inactivity. */
const INACTIVITY_WARN_MS = 3 * 60_000
/** Effective lock after this much inactivity (warn + grace). */
const INACTIVITY_LOCK_MS = 5 * 60_000

type UseClinicalSessionArgs = Pick<
  ClinicalBootState,
  | 'runtime'
  | 'site'
  | 'selected'
  | 'demoReady'
  | 'setDemoReady'
  | 'recoverDemoOrShow'
  | 'demoSeedDone'
  | 'setError'
> & {
  entry: EntryIntent | null
  setEntry: (entry: EntryIntent | null) => void
}

export type ClinicalSessionState = {
  session: Session | null
  setSession: Dispatch<SetStateAction<Session | null>>
  tabSessionChecked: boolean
  indexReady: boolean
  dirty: boolean
  setDirty: Dispatch<SetStateAction<boolean>>
  dbNotice: DbLifecycleEvent | null
  locked: boolean
  unlockServerSessionPending: boolean
  setUnlockServerSessionPending: Dispatch<SetStateAction<boolean>>
  resuming: boolean
  setResuming: Dispatch<SetStateAction<boolean>>
  resumed: number
  setResumed: Dispatch<SetStateAction<number>>
  workspaceActivity: { locked: boolean; resumed: number }
  unsaved: { dirty: boolean; setDirty: Dispatch<SetStateAction<boolean>> }
  inactivity: ReturnType<typeof useInactivityLock>
  lockScreen: () => void
  openAuthenticatedSession: (auth: AuthenticatedSession, siteId?: string) => void
  endSession: () => void | Promise<void>
  clearLockedTokens: () => void
  reattachLockedTokens: () => void
  setTabSessionChecked: Dispatch<SetStateAction<boolean>>
  setLocked: Dispatch<SetStateAction<boolean>>
}

export function useClinicalSession({
  runtime,
  site,
  selected,
  demoReady,
  setDemoReady,
  recoverDemoOrShow,
  demoSeedDone,
  setError,
  entry,
  setEntry,
}: UseClinicalSessionArgs): ClinicalSessionState {
  const [session, setSession] = useState<Session | null>(null)
  /** True while logout flushes the outbox — hold the inactivity lock so it cannot overlay sign-in. */
  const [flushingLogout, setFlushingLogout] = useState(false)
  const [tabSessionChecked, setTabSessionChecked] = useState(false)
  const [indexReady, setIndexReady] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [dbNotice, setDbNotice] = useState<DbLifecycleEvent | null>(null)
  const [locked, setLocked] = useState(false)
  const lockedTokens = useRef<SyncTokenSnapshot | null>(null)
  /** Set when unlock re-derived the DEK but the server refused a fresh person session. */
  const [unlockServerSessionPending, setUnlockServerSessionPending] = useState(false)
  // Between the local unlock and the server's answer to the re-proof: the screen is open, sync and
  // the calls to the server wait, so none goes out with the session the lock held.
  const [resuming, setResuming] = useState(false)
  // Bumped once that answer is in: what read the server reads again with the fresh session.
  const [resumed, setResumed] = useState(0)
  const workspaceActivity = useMemo(() => ({ locked, resumed }), [locked, resumed])

  // Automatic lock on inactivity: warn at 3 min, lock at 5 min. Purges the DEK, narrows the read
  // guard, and pauses sync until re-auth. Armed for any open session, encrypted or not.
  //
  // `holdWhile` covers intervals where the user cannot be active: the splash while the demo seed
  // runs, and logout while the outbox flushes. Locking mid-seed would purge the DEK the seed is
  // using; locking mid-logout overlays the sign-in door. The clock stays armed and the hold is
  // capped, so a hung operation still locks (§4 fail-closed).
  const preparingBehindSplash = demoBootstrap && !demoReady
  // One lock, two callers: inactivity, and the sync banner's "confirm with my password" when the
  // person session has lapsed — the unlock is what re-proves the person to the server.
  const lockScreen = () => {
    // Pull the sync bearer + person-session out of every store so a locked, unattended tab holds
    // no credential that reaches the server's cleartext endpoints. Restored on unlock.
    const siteId = session?.ctx.siteId
    if (siteId) lockedTokens.current = detachSyncTokens(siteId)
    setUnlockServerSessionPending(false)
    setSession((s) => (s ? { ...s, dek: undefined, pseudonymKey: undefined } : s))
    runtime?.readGuard.set(SIGN_IN_SCOPE)
    setLocked(true)
  }
  const inactivity = useInactivityLock(session !== null && !locked, {
    warnAfterMs: INACTIVITY_WARN_MS,
    lockAfterMs: INACTIVITY_LOCK_MS,
    holdWhile: preparingBehindSplash || flushingLogout,
    onLock: lockScreen,
  })
  // A logout (null session) clears any lock left pending.
  useEffect(() => {
    if (session === null && locked) setLocked(false)
  }, [session, locked])
  // A session restored by the tab makes the entry moot: the person is already inside.
  useEffect(() => {
    if (session && entry) setEntry(null)
  }, [session, entry, setEntry])
  // Before a session the tab is the product; once signed in, the Workspace names each screen.
  useEffect(() => {
    if (!session) document.title = documentTitle()
  }, [session])
  const unsaved = useMemo(() => ({ dirty, setDirty }), [dirty])

  // Multi-tab lifecycle events of the database (blocked / versionchange) → UI notice.
  useEffect(() => {
    const onDb = (e: Event) => setDbNotice((e as CustomEvent<DbLifecycleEvent>).detail)
    window.addEventListener(DB_LIFECYCLE_EVENT, onDb)
    return () => window.removeEventListener(DB_LIFECYCLE_EVENT, onDb)
  }, [])

  // Encryption at rest: DEK → repos, patient index, RBAC read guard, journal re-seal.
  useEffect(() => {
    if (!runtime) return
    runtime.keyProvider.setDek(session?.dek)
    // Authorization does NOT depend on encryption: who may read is decided by the role, and whether
    // rows are sealed is a separate concern. Locked or signed out ⇒ back to the sign-in scope, which
    // reads no record.
    if (session && !locked) {
      runtime.readGuard.set({
        kind: 'session',
        ctx: sessionRights(session),
      })
    } else {
      runtime.readGuard.set(SIGN_IN_SCOPE)
    }
    if (!session?.dek) {
      runtime.patientIndex.clear()
      setIndexReady(false)
      return
    }
    let cancelled = false
    setIndexReady(false)
    void loadActivePatients(runtime.db, runtime.keyProvider)
      .then(async ({ patients, unreadableIds }) => {
        if (cancelled) return
        runtime.patientIndex.replaceAll(patients)
        if (unreadableIds.length > 0) {
          // Reaches the collected channel: a chart that vanishes from search is an availability
          // fault on a medical record and must be visible beyond a single workstation's dev console.
          reportEvent('patient.index_unreadable')
          // eslint-disable-next-line no-console -- local console too, for the dev session: a count, no identifier
          console.warn(`[patientIndex] ${unreadableIds.length} active chart(s) unreadable, skipped`)
        }
        await resealJournals(runtime.db, runtime.keyProvider, runtime.readGuard)
        if (cancelled) return
        setIndexReady(true)
      })
      .catch((e) => {
        if (!cancelled) setError(userFacingError(e))
      })
    // Charts another workstation registers reach this one through a pull: keep search current —
    // not behind the lock, where nothing may be read.
    const stopFollowing = locked ? () => {} : followPeerCharts(runtime)
    return () => {
      cancelled = true
      stopFollowing()
    }
    // setError is stable enough; including it would only re-arm crypto/index on setter identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, session, locked])

  /**
   * Patient SEARCH leaves a trace while someone is signed in. Installed on the index rather than on
   * each screen that searches, so there is no call-site list to maintain; torn down with the session
   * so a locked or logged-out workstation attributes nothing to the previous user. Never records the
   * query itself, which is patient data.
   */
  useEffect(() => {
    if (!runtime || !session) return
    const actor = sessionActor(session)
    const sink = createSearchAuditSink(runtime.db, actor, runtime.keyProvider)
    runtime.patientIndex.setSearchAuditSink(sink.record)
    // Printing is an exfiltration channel too: the kind is a closed vocabulary, never a document
    // label, which would quote patient data.
    setPrintAuditSink((kind, target) => {
      void logAccessBestEffort(
        runtime.db,
        { actor, ...printAccessEvent(kind, target) },
        runtime.keyProvider,
      )
    })
    return () => {
      runtime.patientIndex.setSearchAuditSink(null)
      setPrintAuditSink(null)
      sink.reset()
    }
  }, [runtime, session])

  // Switching facility: purge session (each DB has its own users/DEK).
  useEffect(() => {
    if (!selected) return
    setSession(null)
    setTabSessionChecked(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the database name changes
  }, [selected?.dbName])

  // Restore tab session after refresh: restores WHO you are, never the DEK — the key is never
  // written to sessionStorage, so it cannot come back on F5.
  //
  // Not while an account entry is in flight: this tab may still hold the previous sign-in's
  // identity, and the restore can race the entry, leaving the person on a key-less session before
  // the entry writes its own tab session.
  useEffect(() => {
    if (!runtime || !site || !selected || selected.isNew || session || entry) return
    let cancelled = false
    setTabSessionChecked(false)
    void restoreTabSession(runtime, site, selected.dbName).then(async (restored) => {
      if (cancelled) return
      if (restored) {
        // restoreTabSession never carries a DEK, so an encrypted vault always needs a fresh unlock
        // after refresh. Decide that BEFORE publishing the session: `session` is a dependency of
        // this effect, so publishing first would re-run the cleanup with `cancelled` already true,
        // skipping the lock and leaving the person on a key-less splash with no unlock prompt.
        const needsUnlock = await siteRequiresUnlock(runtime)
        if (cancelled) return
        if (needsUnlock) setLocked(true)
        setSession(restored)
      }
      setTabSessionChecked(true)
    })
    return () => {
      cancelled = true
    }
  }, [runtime, site, selected, session, entry])

  // Demo bootstrap: load the dense patients automatically (no Settings click).
  useEffect(() => {
    if (!demoBootstrap || !runtime || !session || !indexReady || !selected) return
    const facility = demoFacilityByDbName(selected.dbName)
    if (!facility) {
      // Another establishment, reached from the demo's sign-in: nothing to seed.
      setDemoReady(true)
      return
    }
    // Latch + cancel: a `session`/`indexReady` identity flicker must release the latch, or the
    // remount never seeds and the splash stays forever (see demoSeedLatch.ts).
    const attempt = beginDemoSeed(demoSeedDone)
    if (!attempt) return

    void loadDemoBootstrap()
      .then(async (demo) => {
        const result = await demo.ensureDemoPatients(runtime, session)
        return { demo, result }
      })
      .then(async ({ demo, result }) => {
        if (attempt.abandoned) return
        if (!result.alreadyPresent) {
          const { patients } = await loadActivePatients(runtime.db, runtime.keyProvider)
          if (attempt.abandoned) return
          runtime.patientIndex.replaceAll(patients)
        }
        // Open the desk once the cohort is present. Exhaustive setup and today's clinic flush
        // themselves; logout also flushes so a role switch cannot push another user's outbox.
        setDemoReady(true)
        void demo
          .ensureDemoExhaustive(runtime, session, facility)
          .catch((e) => {
            if (!attempt.abandoned) logFailure('demo.ensureDemoExhaustive', e)
          })
          .then(() => (attempt.abandoned ? undefined : demo.ensureDemoTodayNow(runtime, session)))
          .catch((e) => {
            if (!attempt.abandoned) logFailure('demo.ensureDemoToday', e)
          })
      })
      .catch((e) => {
        demoSeedDone.current = false
        if (!attempt.abandoned) void recoverDemoOrShow(e, () => attempt.abandoned)
      })
    return () => {
      attempt.cancel()
    }
    // `selected` is intentionally omitted: switching facility resets `session` to null
    // (effect above), which retriggers THIS effect via `session`. Adding it would re-run demo seed
    // on a mere object identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoBootstrap, runtime, session, indexReady])

  function openAuthenticatedSession(auth: AuthenticatedSession, siteId?: string) {
    if (!selected) return
    const resolvedSiteId = siteId ?? site?.siteId
    if (!resolvedSiteId) return
    persistTabSession(selected.dbName, resolvedSiteId, auth.session.user.id)
    setSession(auth.session)
    setTabSessionChecked(true)
    setLocked(false)
  }

  async function endSession() {
    const siteId = site?.siteId
    // Flush under THIS role before clearing credentials: `/push` authorises the live session, not
    // the change's authorId. Hold the inactivity lock so a slow flush cannot overlay sign-in.
    setFlushingLogout(true)
    try {
      if (runtime && siteId && loadSyncToken(siteId) && loadPersonSession(siteId)) {
        try {
          await syncNow(runtime.db, siteId, runtime.device.deviceId, {
            siteId,
            keyProvider: runtime.keyProvider,
            readGuard: runtime.readGuard,
          })
        } catch {
          /* still leave */
        }
      }
    } finally {
      clearTabSession()
      lockedTokens.current = null
      setUnlockServerSessionPending(false)
      setResuming(false)
      setLocked(false)
      setSession(null)
      if (siteId) {
        if (loadSyncToken(siteId) && loadPersonSession(siteId)) {
          void facilityLogout(siteId).catch(() => undefined)
        }
        clearSyncToken(siteId)
      }
      setFlushingLogout(false)
    }
  }

  function clearLockedTokens() {
    lockedTokens.current = null
  }

  function reattachLockedTokens() {
    // Put the sync credentials detached at lock time back where sync reads them, so an
    // unlock in this tab resumes sync without a fresh online login.
    if (lockedTokens.current) {
      reattachSyncTokens(lockedTokens.current)
      lockedTokens.current = null
    }
  }

  return {
    session,
    setSession,
    tabSessionChecked,
    indexReady,
    dirty,
    setDirty,
    dbNotice,
    locked,
    unlockServerSessionPending,
    setUnlockServerSessionPending,
    resuming,
    resumed,
    setResuming,
    setResumed,
    workspaceActivity,
    unsaved,
    inactivity,
    lockScreen,
    openAuthenticatedSession,
    endSession,
    clearLockedTokens,
    reattachLockedTokens,
    setTabSessionChecked,
    setLocked,
  }
}
