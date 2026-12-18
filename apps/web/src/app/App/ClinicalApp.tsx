import { useRef, useState } from 'react'
import { UnsavedConsultationContext } from '@/app/unsaved'
import { clearTabSession, clearTabWorkspace, persistTabSession } from '@/auth/tabSession'
import { clearAllSyncTokens } from '@/sync/config'
import { listWorkspaces } from '@/app/workspaces'
import { eraseRevokedWorkstation } from '@/app/revocation'
import { ErrorBoundary } from '@/ui/shell/ErrorBoundary'
import { ChromeErrorFallback } from '@/ui/shell/ChromeErrorFallback'
import { GlobalRuntimeErrorBanner } from '@/ui/shell/GlobalRuntimeErrorBanner'
import { LockOverlay } from '@/ui/shell/LockOverlay'
import { InactivityWarningBanner } from '@/ui/shell/InactivityWarningBanner'
import { PwaUpdater } from '@/app/PwaUpdater'
import { InstallBanner } from '@/ui/shell/InstallBanner'
import type { EcosystemClient } from '@/ecosystem/ecosystemClient'
import { takePendingEntry, type EntryIntent } from '@/ecosystem/entryIntent'
import { S } from '@/i18n'
import { quietCatch } from '@/ui/shell/quietCatch'
import { DbLifecycleNotice } from './bootChrome'
import { ClinicalScreens } from './ClinicalScreens'
import { useClinicalBoot } from './useClinicalBoot'
import { useClinicalSession } from './useClinicalSession'

function ClinicalApp({ ecosystemClient }: { ecosystemClient: EcosystemClient }) {
  // The establishment chosen on `/pro/compte`, if the shell is mounting because of it.
  // Taken once: a reload or a second mount starts on the ordinary path.
  const [entry, setEntry] = useState<EntryIntent | null>(() => takePendingEntry())
  // The same intent, for the one-shot boot effect that picks the workspace: a ref, because that
  // effect must not re-run when the entry is consumed.
  const bootEntry = useRef(entry)

  const boot = useClinicalBoot(bootEntry)
  const clinicalSession = useClinicalSession({
    runtime: boot.runtime,
    site: boot.site,
    selected: boot.selected,
    demoReady: boot.demoReady,
    setDemoReady: boot.setDemoReady,
    recoverDemoOrShow: boot.recoverDemoOrShow,
    demoSeedDone: boot.demoSeedDone,
    setError: boot.setError,
    entry,
    setEntry,
  })

  // Return to the facility selector: purges session/site/runtime (the effect closes the database) and
  // refreshes the list (a facility may have been created or deleted in the meantime).
  function goToSelector() {
    clearTabSession()
    clearTabWorkspace()
    clearAllSyncTokens()
    clinicalSession.clearLockedTokens()
    clinicalSession.setTabSessionChecked(false)
    clinicalSession.setSession(null)
    boot.setSite(null)
    boot.setRuntime(null)
    boot.setSelected(null)
    void listWorkspaces().then(boot.setWorkspaces).catch(quietCatch('listWorkspaces'))
  }

  // The facility revoked this workstation: close everything, erase the facility's database and
  // browser secrets, and show the facility list with the reason. The effect closes the database when
  // the runtime goes; the deletion waits for that close.
  async function eraseThisWorkstation() {
    const dbName = boot.selected?.dbName
    const siteId = boot.site?.siteId
    goToSelector()
    if (!dbName || !siteId) return
    try {
      await eraseRevokedWorkstation(dbName, siteId)
    } finally {
      boot.setRevokedNotice(true)
      void listWorkspaces().then(boot.setWorkspaces).catch(quietCatch('listWorkspaces'))
    }
  }

  const { content, workspaceShown } = ClinicalScreens({
    error: boot.error,
    setError: (message) => boot.setError(message),
    demoProvisioning: boot.demoProvisioning,
    workspaces: boot.workspaces,
    selected: boot.selected,
    revokedNotice: boot.revokedNotice,
    runtime: boot.runtime,
    session: clinicalSession.session,
    site: boot.site,
    storage: boot.storage,
    indexReady: clinicalSession.indexReady,
    demoReady: boot.demoReady,
    entry,
    tabSessionChecked: clinicalSession.tabSessionChecked,
    ecosystemClient,
    workspaceActivity: clinicalSession.workspaceActivity,
    locked: clinicalSession.locked,
    resuming: clinicalSession.resuming,
    unlockServerSessionPending: clinicalSession.unlockServerSessionPending,
    setUnlockServerSessionPending: clinicalSession.setUnlockServerSessionPending,
    setWorkspaces: boot.setWorkspaces,
    setSite: boot.setSite,
    setEntry,
    openWorkspace: boot.openWorkspace,
    goToSelector,
    openAuthenticatedSession: clinicalSession.openAuthenticatedSession,
    endSession: clinicalSession.endSession,
    lockScreen: clinicalSession.lockScreen,
    setSession: clinicalSession.setSession,
    onWorkstationRevoked: () => void eraseThisWorkstation(),
  })

  const activeSession = clinicalSession.session

  return (
    <UnsavedConsultationContext.Provider value={clinicalSession.unsaved}>
      {/* Display guardrail (§6): a screen crash shows a message + reload instead
          of a blank page. Reset on session/site change. */}
      <ErrorBoundary
        resetKey={`${boot.selected?.dbName ?? 'none'}:${activeSession?.user.id ?? 'anon'}:${boot.site?.siteId ?? 'none'}`}
      >
        {workspaceShown ? null : (
          <div className="px-4 pt-4 empty:hidden">
            <GlobalRuntimeErrorBanner />
          </div>
        )}
        {content}
      </ErrorBoundary>
      {clinicalSession.dbNotice ? (
        <ErrorBoundary
          resetKey={clinicalSession.dbNotice}
          fallback={<ChromeErrorFallback message={S.errors.generic} />}
        >
          <DbLifecycleNotice kind={clinicalSession.dbNotice} />
        </ErrorBoundary>
      ) : null}
      {boot.runtime ? (
        <ErrorBoundary resetKey={boot.runtime.device.deviceId} fallback={<ChromeErrorFallback />}>
          <InstallBanner storage={boot.storage} />
        </ErrorBoundary>
      ) : null}
      <ErrorBoundary fallback={<ChromeErrorFallback />}>
        <PwaUpdater />
      </ErrorBoundary>
      <ErrorBoundary fallback={<ChromeErrorFallback />}>
        <InactivityWarningBanner
          visible={clinicalSession.inactivity.warning}
          remainingMs={clinicalSession.inactivity.remainingMs}
        />
      </ErrorBoundary>
      {activeSession && clinicalSession.locked && boot.runtime ? (
        <ErrorBoundary
          resetKey={`lock:${activeSession.user.id}`}
          fallback={
            // Opaque like the lock itself: a crashed lock must still hide the record behind it.
            <div className="fixed inset-0 z-overlay grid place-items-center bg-page p-4">
              <p className="max-w-sm text-base text-ink" role="alert">
                {S.errors.generic}
              </p>
            </div>
          }
        >
          <LockOverlay
            rt={boot.runtime}
            session={activeSession}
            onUnlock={(auth) => {
              if (boot.selected) {
                // Identity survives F5; DEK does not — never persist dekBytes.
                // Use the pre-unlock session userId (not auth.session) so unlock return material
                // never flows into sessionStorage (CodeQL clear-text-storage taint break).
                persistTabSession(boot.selected.dbName, activeSession.ctx.siteId, activeSession.user.id)
              }
              clinicalSession.reattachLockedTokens()
              clinicalSession.setUnlockServerSessionPending(false)
              clinicalSession.setResuming(true)
              clinicalSession.setSession(auth.session)
              clinicalSession.setLocked(false)
            }}
            onResumed={(restored) => {
              clinicalSession.setResuming(false)
              clinicalSession.setResumed((n) => n + 1)
              if (!restored) clinicalSession.setUnlockServerSessionPending(true)
            }}
            onSwitchUser={() => {
              clinicalSession.setLocked(false)
              void clinicalSession.endSession()
            }}
            onForceLogout={() => {
              clinicalSession.setLocked(false)
              void clinicalSession.endSession()
            }}
          />
        </ErrorBoundary>
      ) : null}
    </UnsavedConsultationContext.Provider>
  )
}

export { ClinicalApp }
