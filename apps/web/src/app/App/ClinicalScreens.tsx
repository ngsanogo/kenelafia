import type { Dispatch, ReactNode, SetStateAction } from 'react'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AuthenticatedSession, Session } from '@/auth/session'
import type { StorageStatus } from '@/app/persist'
import {
  deleteWorkspaceData,
  listWorkspaces,
  newWorkspaceDbName,
  registerWorkspace,
  touchWorkspace,
  type WorkspaceEntry,
} from '@/app/workspaces'
import { persistTabWorkspace } from '@/auth/tabSession'
import { EnrollmentScreen } from '@/ui/screens/EnrollmentScreen'
import { LoginScreen } from '@/ui/screens/LoginScreen'
import { WorkspaceSelectorScreen } from '@/ui/screens/WorkspaceSelectorScreen'
import { Workspace } from '@/ui/shell/Workspace'
import { WorkspaceActivityProvider } from '@/ui/common/workspaceActivity'
import { EnterEstablishmentScreen } from '@/ecosystem/EnterEstablishmentScreen'
import type { EcosystemClient } from '@/ecosystem/ecosystemClient'
import type { EntryIntent } from '@/ecosystem/entryIntent'
import {
  allowLocalWorkspaceManagement,
  firstSignInDoor,
  requiresPlatformProvisioning,
} from '@/app/platformRouting'
import { loadDemoBootstrap } from '@/demo/lazy'
import { demoBootstrap } from './useClinicalBoot'
import { nowIso } from '@/core/clock'
import { S } from '@/i18n'
import { userFacingError } from '@/ui/common/errorMessage'
import { quietCatch } from '@/ui/shell/quietCatch'
import { Fatal, Splash } from './bootChrome'

export type ClinicalScreensProps = {
  error: string | null
  setError: (message: string) => void
  demoProvisioning: boolean
  workspaces: WorkspaceEntry[] | null
  selected: { dbName: string; isNew: boolean } | null
  revokedNotice: boolean
  runtime: AppRuntime | null
  session: Session | null
  site: SiteSingleton | null
  storage: StorageStatus | null
  indexReady: boolean
  demoReady: boolean
  entry: EntryIntent | null
  tabSessionChecked: boolean
  ecosystemClient: EcosystemClient
  workspaceActivity: { locked: boolean; resumed: number }
  locked: boolean
  resuming: boolean
  unlockServerSessionPending: boolean
  setUnlockServerSessionPending: Dispatch<SetStateAction<boolean>>
  setWorkspaces: (ws: WorkspaceEntry[]) => void
  setSite: (site: SiteSingleton) => void
  setEntry: (entry: EntryIntent | null) => void
  openWorkspace: (dbName: string, isNew: boolean) => void
  goToSelector: () => void
  openAuthenticatedSession: (auth: AuthenticatedSession, siteId?: string) => void
  endSession: () => void | Promise<void>
  lockScreen: () => void
  setSession: Dispatch<SetStateAction<Session | null>>
  onWorkstationRevoked: () => void
}

export function ClinicalScreens(props: ClinicalScreensProps): {
  content: ReactNode
  workspaceShown: boolean
} {
  const {
    error,
    setError,
    demoProvisioning,
    workspaces,
    selected,
    revokedNotice,
    runtime,
    session,
    site,
    storage,
    indexReady,
    demoReady,
    entry,
    tabSessionChecked,
    ecosystemClient,
    workspaceActivity,
    locked,
    resuming,
    unlockServerSessionPending,
    setUnlockServerSessionPending,
    setWorkspaces,
    setSite,
    setEntry,
    openWorkspace,
    goToSelector,
    openAuthenticatedSession,
    endSession,
    lockScreen,
    setSession,
    onWorkstationRevoked,
  } = props

  let content: ReactNode
  // The workspace shows the runtime-error note under its own bar; every other screen gets it here.
  let workspaceShown = false
  if (error) {
    content = (
      <Fatal
        message={error}
        onDemoReset={
          demoBootstrap
            ? () => {
                void loadDemoBootstrap().then(async (demo) => {
                  demo.clearDemoBootHeal()
                  await demo.recoverDemoBootFailure()
                })
              }
            : undefined
        }
      />
    )
  } else if (demoProvisioning || workspaces === null) {
    content = <Splash message={S.app.demoProvisioning} />
  } else if (!selected) {
    content = (
      <WorkspaceSelectorScreen
        workspaces={workspaces}
        notice={revokedNotice ? S.workspaces.workstationRevoked : undefined}
        onOpen={(dbName) => openWorkspace(dbName, false)}
        onCreate={
          allowLocalWorkspaceManagement() ? () => openWorkspace(newWorkspaceDbName(), true) : undefined
        }
        onDelete={
          allowLocalWorkspaceManagement()
            ? (entry) => {
                void deleteWorkspaceData(entry.dbName)
                  .then(() => listWorkspaces().then(setWorkspaces))
                  .catch((e) => setError(userFacingError(e)))
              }
            : undefined
        }
        onSetupFirstDevice={
          allowLocalWorkspaceManagement() ? undefined : () => openWorkspace(newWorkspaceDbName(), true)
        }
      />
    )
  } else if (!runtime) {
    content = <Splash />
  } else if (session && site) {
    // Workspace only once the patient index is rebuilt (decrypted) — otherwise a brief
    // opening screen, so as never to present an empty patient list during decryption.
    workspaceShown = indexReady && demoReady
    content =
      indexReady && demoReady ? (
        <WorkspaceActivityProvider value={workspaceActivity}>
          <Workspace
            rt={runtime}
            site={site}
            session={session}
            storage={storage}
            syncPaused={locked || resuming}
            unlockServerSessionPending={unlockServerSessionPending}
            onDismissUnlockServerSessionPending={() => setUnlockServerSessionPending(false)}
            onLogout={() => {
              void endSession()
            }}
            onReauthenticate={lockScreen}
            onSessionUpdate={setSession}
            onWorkstationRevoked={onWorkstationRevoked}
          />
        </WorkspaceActivityProvider>
      ) : (
        <Splash message={demoBootstrap ? S.app.demoLoadingPatients : undefined} />
      )
  } else if (entry && !session) {
    content = (
      <EnterEstablishmentScreen
        rt={runtime}
        site={site}
        intent={entry}
        client={ecosystemClient}
        onEntered={(result) => {
          if (result.createdSite) {
            void registerWorkspace({
              dbName: selected.dbName,
              siteId: result.site.siteId,
              name: result.site.name,
              codePrefix: result.site.codePrefix,
              createdAt: result.site.createdAt,
              lastUsedAt: nowIso(),
            })
              .then(() => listWorkspaces().then(setWorkspaces))
              .catch((e) => setError(userFacingError(e)))
          } else {
            void touchWorkspace(selected.dbName).catch(quietCatch('touchWorkspace'))
          }
          setSite(result.site)
          persistTabWorkspace(selected.dbName)
          setEntry(null)
          openAuthenticatedSession(result.auth, result.site.siteId)
        }}
        onFallback={() => setEntry(null)}
      />
    )
  } else if (!site) {
    const door = firstSignInDoor(selected.dbName)
    content =
      door === 'demo-preparing' ? (
        <Splash message={S.app.demoPreparing} />
      ) : door === 'local-enrollment' ? (
        <EnrollmentScreen
          rt={runtime}
          onBack={workspaces.length > 0 ? goToSelector : undefined}
          onEnrolled={(s, auth) => {
            void registerWorkspace({
              dbName: selected.dbName,
              siteId: s.siteId,
              name: s.name,
              codePrefix: s.codePrefix,
              createdAt: s.createdAt,
              lastUsedAt: nowIso(),
            })
              .then(() => listWorkspaces().then(setWorkspaces))
              .catch((e) => setError(userFacingError(e)))
            setSite(s)
            persistTabWorkspace(selected.dbName)
            openAuthenticatedSession(auth, s.siteId)
          }}
        />
      ) : (
        <LoginScreen
          rt={runtime}
          site={null}
          onBack={workspaces.length > 0 ? goToSelector : undefined}
          onBootstrap={(s, auth) => {
            void registerWorkspace({
              dbName: selected.dbName,
              siteId: s.siteId,
              name: s.name,
              codePrefix: s.codePrefix,
              createdAt: s.createdAt,
              lastUsedAt: nowIso(),
            })
              .then(() => listWorkspaces().then(setWorkspaces))
              .catch((e) => setError(userFacingError(e)))
            setSite(s)
            persistTabWorkspace(selected.dbName)
            openAuthenticatedSession(auth, s.siteId)
          }}
          onLogin={() => {}}
        />
      )
  } else if (!session && !tabSessionChecked) {
    content = <Splash message={demoBootstrap ? S.app.demoPreparing : undefined} />
  } else if (!session) {
    if (demoBootstrap) {
      content = (
        <LoginScreen
          rt={runtime}
          site={site}
          onBack={workspaces.length > 1 ? goToSelector : undefined}
          // A demo with a server reaches any facility the operator created, by its administrator's
          // identifier and password.
          onOtherFacility={
            requiresPlatformProvisioning() ? () => openWorkspace(newWorkspaceDbName(), true) : undefined
          }
          demoMode
          onLogin={(auth) => {
            void touchWorkspace(selected.dbName).catch(quietCatch('touchWorkspace'))
            openAuthenticatedSession(auth)
          }}
        />
      )
    } else {
      content = (
        <LoginScreen
          rt={runtime}
          site={site}
          onBack={goToSelector}
          onLogin={(auth) => {
            void touchWorkspace(selected.dbName).catch(quietCatch('touchWorkspace'))
            openAuthenticatedSession(auth)
          }}
        />
      )
    }
  }

  return { content, workspaceShown }
}
