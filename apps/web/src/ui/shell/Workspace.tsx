import { Suspense, useMemo, useState, useEffect, useReducer, useRef, useCallback } from 'react'
import { AlertTriangle, Info } from 'lucide-react'
import { useLoadEffect } from '../common/useLoadEffect'
import { Alert, Button } from '../common/primitives'
import { TopBar, type WorkspaceTabId } from './TopBar'
import { SideNav, type SideNavEntry } from './SideNav'
import { useMediaQuery } from '../common/useMediaQuery'
import { HelpScreen } from '../help/HelpScreen'
import { KeyboardShortcutsDialog, useShortcutsKey } from './KeyboardShortcuts'
import { CommandPalette, buildCommandPaletteItems, useCommandPaletteKey } from './CommandPalette'
import { NoteAction, NoteLine } from '../common/NoteAction'
import { SyncErrorBanner } from './SyncErrorBanner'
import { SyncDivergenceBanner } from './SyncDivergenceBanner'
import { OfflineBanner } from './OfflineBanner'
import { SyncReviewBanner } from './SyncReviewBanner'
import { focusSettingsSection } from '../settings/SettingsView'
import { ClockSkewBanner } from './ClockSkewBanner'
import { InstallBanner } from './InstallBanner'
import { AccessEndingBanner } from './AccessEndingBanner'
import { GlobalRuntimeErrorBanner } from './GlobalRuntimeErrorBanner'
import { ClinicalContentWarning } from './ClinicalContentWarning'
import { MyAccountView } from '../account/MyAccountView'
import { SettingsView } from '../settings/SettingsView'
import { ScreenFallback } from './ScreenFallback'
import { ErrorBoundary } from './ErrorBoundary'
import { HomeScreen } from '../screens/HomeScreen'
import { MODULE_REGISTRY } from '../modules/registry'
import { selectVisibleModules, moduleForIntent } from '../modules/select'
import type { ModuleNav, ModuleIntent } from '../modules/contract'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { StorageStatus } from '@/app/persist'
import { useSyncEngine } from '@/sync/useSyncEngine'
import { useWorkspaceActivity } from '@/ui/common/workspaceActivity'
import { isDemoBootstrapEnabled } from '@/demo/config'
import { loadDemoBootstrap } from '@/demo/lazy'
import { sessionCan, reloadSessionPolicy, sessionWithinModules, type Session } from '@/auth/session'
import { applyPatientActions } from '@/booking/patientActions'
import { useNotify } from '@/ui/common/Toast'
import { cashQueueBadgeCount, cashQueueCounts } from '@/repo/cashQueue'
import { CASH_QUEUE_CHANGED_EVENT } from '@/repo/billing'
import { worklistBadgeCount, worklistCounts } from '@/repo/worklist'
import { resolveModuleFlags } from '@kenelafia/api-contract'
import { nowIso, todayLocalIso } from '@/core/clock'
import { reportEvent } from '@/core/observability'
import { resolveMerged } from '@/repo/patients'
import { useDocumentTitle } from './useDocumentTitle'
import { tabFromPath, useWorkspaceAddress } from './workspaceRoute'
import { useDeactivationSignOut } from './useDeactivationSignOut'
import { useWorkstationRevocation } from './useWorkstationRevocation'
import { formatPatientName } from '../patient/patientLabels'
import { CurrencyProvider } from '@/ui/common/money'

/**
 * Workspace shell — the top bar, the notes under it, then the screen.
 * Navigation is generated from MODULE_REGISTRY (visible ∩ enabled ∩ RBAC).
 */
export function Workspace({
  rt,
  site: initialSite,
  session: signedIn,
  storage,
  syncPaused = false,
  unlockServerSessionPending = false,
  onDismissUnlockServerSessionPending,
  onLogout,
  onReauthenticate,
  onSessionUpdate,
  onWorkstationRevoked,
}: {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  storage: StorageStatus | null
  syncPaused?: boolean
  unlockServerSessionPending?: boolean
  onDismissUnlockServerSessionPending?: () => void
  onLogout: () => void | Promise<void>
  /** Locks the screen so its unlock re-proves the person (lapsed person session). */
  onReauthenticate?: () => void
  /** Propagates hot-reloaded UserPolicy into App state. */
  onSessionUpdate?: (session: Session) => void
  /** The facility revoked this workstation: erase what it holds. */
  onWorkstationRevoked?: () => void
}) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const mainRef = useRef<HTMLElement>(null)
  const [intent, setIntent] = useState<ModuleIntent | null>(null)
  /** Patient kept in the shell while the clinician navigates away mid-visit. */
  const [activePatient, setActivePatient] = useState<{ id: string; name: string } | null>(null)
  const [site, setSite] = useState(initialSite)
  // What the person may do here: their role and policy, less what the facility's modules leave out.
  const session = useMemo(() => sessionWithinModules(signedIn, site), [signedIn, site])
  const [policyNotice, setPolicyNotice] = useState(false)
  const role = session.user.role
  const permissionOverrides = session.permissionOverrides

  const {
    snapshot: syncSnapshot,
    refreshStatus,
    triggerSync,
    resumeAfterRollback,
  } = useSyncEngine(rt, site, {
    paused: syncPaused,
    keyProvider: rt.keyProvider,
    /**
     * DEMO ONLY. Production passes nothing, so the engine's fail-closed default applies:
     * stop, show the banner, let a human decide — the local copy may be the only one left.
     *
     * The demo's local copy is synthetic and rebuildable, so there the right answer is to discard
     * and start over, which is what makes `pnpm demo:clean && pnpm demo` just work again. Reached
     * through the lazy loader so the demo fixtures stay out of the production entry chunk
     * (`demo/lazy.ts`, guarded by bundleBoundary.test.ts).
     */
    onDivergence: isDemoBootstrapEnabled()
      ? async () => {
          const demo = await loadDemoBootstrap()
          await demo.healDemoDivergence()
          window.location.reload()
        }
      : undefined,
  })
  useDeactivationSignOut(syncSnapshot.lastError, site.siteId, session.user.id, () => {
    void onLogout()
  })
  useWorkstationRevocation(syncSnapshot.lastError, onWorkstationRevoked)

  // Memoised so the compiler knows it is not mutated after the hooks below read it.
  const visible = useMemo(
    () => selectVisibleModules(MODULE_REGISTRY, site, role, permissionOverrides),
    [site, role, permissionOverrides],
  )
  const showSettings = canAccessSettings(session)
  const billingModuleVisible = visible.some((m) => m.id === 'billing')
  const canApplyPatientChanges =
    visible.some((m) => m.id === 'agenda') && sessionCan(session, 'appointment:write')
  const availableTabs: WorkspaceTabId[] = [
    'home',
    'account',
    'help',
    ...(showSettings ? (['settings'] as const) : []),
    ...visible.map((m) => m.id),
  ]
  // The address names the screen: a reload reopens it. Otherwise everyone lands on the
  // day — Aujourd’hui opens on a clinician's own patients, on the arrivals for the desk, on what
  // waits to be paid for the till.
  const [tab, setTab] = useState<WorkspaceTabId>(
    () => tabFromPath(window.location.pathname, availableTabs) ?? 'home',
  )
  // Counts the requests for a screen. Asking again for the module already shown opens it afresh: the
  // menu comes back to its list, the patient at hand opens over another chart.
  const [visit, arrive] = useReducer((n: number) => n + 1, 0)
  const showFromAddress = useCallback((next: WorkspaceTabId) => {
    arrive()
    setIntent(null)
    setTab(next)
  }, [])
  useWorkspaceAddress(tab, availableTabs, showFromAddress)
  const [cashQueueBadge, setCashQueueBadge] = useState(0)
  const [followUpBadge, setFollowUpBadge] = useState(0)

  const lastSyncAtRef = useRef(syncSnapshot.lastSuccessAt)

  const refreshSessionPolicy = useCallback(async () => {
    const { session: next, changed } = await reloadSessionPolicy(rt, signedIn)
    if (!changed) return
    onSessionUpdate?.(next)
    setPolicyNotice(true)
    const nextVisible = selectVisibleModules(
      MODULE_REGISTRY,
      site,
      next.user.role,
      next.permissionOverrides,
    )
    const nextShowSettings = canAccessSettings(next)
    setTab((current) => {
      if (current === 'home' || current === 'account' || current === 'help') return current
      if (current === 'settings' && !nextShowSettings) return 'home'
      return nextVisible.some((m) => m.id === current) ? current : 'home'
    })
  }, [rt, signedIn, site, onSessionUpdate])

  // The memo is load-bearing, not an optimisation: `useLoadEffect` below keys off this callback's
  // identity, so an identity that changed every render would re-query the cash queue on every
  // render. React Compiler cannot prove the deps stable through `rt`; without the memo this is a
  // render loop.
  const refreshCashQueueBadge = useCallback(async () => {
    if (!billingModuleVisible) {
      setCashQueueBadge(0)
      return
    }
    const counts = await cashQueueCounts(rt.db, rt.repos, {
      dispensing: sessionCan(session, 'pharmacy:write'),
    })
    setCashQueueBadge(cashQueueBadgeCount(counts))
  }, [rt, billingModuleVisible, session])

  const refreshFollowUpBadge = useCallback(async () => {
    const flags = resolveModuleFlags(site)
    const now = nowIso()
    const today = todayLocalIso()
    const counts = await worklistCounts(rt.db, rt.repos, {
      agenda: flags.agenda,
      billing: flags.billing,
      clinicalRead: sessionCan(session, 'clinical:read'),
      sweepCtx: sessionCan(session, 'clinical:write') ? session.ctx : undefined,
      excludePatientIds: rt.patientIndex.remindersExcludedIds(),
      patients: rt.patientIndex.all(),
      nowIso: now,
      today,
    })
    setFollowUpBadge(worklistBadgeCount(counts))
  }, [rt, session, site])

  // Every refresh of the shell runs through `useLoadEffect`, even one an event asks for: a read that
  // outlives its session must not show the next person an error. Events raise a signal instead.
  const [shellRefresh, refreshShell] = useReducer((n: number) => n + 1, 0)
  const [queueRefresh, refreshQueue] = useReducer((n: number) => n + 1, 0)

  useLoadEffect(refreshSessionPolicy, [shellRefresh])

  useLoadEffect(refreshCashQueueBadge, [shellRefresh, queueRefresh])

  useLoadEffect(refreshFollowUpBadge, [shellRefresh])

  // Patients' cancellations and moves from their manage links reach the agenda through
  // the first desk that may write appointments, after each sync. The toast says how many, never
  // whose: a notification can be read over a shoulder.
  const notify = useNotify()
  const applyPatientChanges = useCallback(async () => {
    if (!canApplyPatientChanges) return
    const { applied, rejected } = await applyPatientActions(rt, session, site.siteId)
    if (applied.length > 0)
      notify({ message: S.booking.patientChangesApplied(applied.length), tone: 'info' })
    if (rejected.length > 0)
      notify({ message: S.booking.patientChangesRefused(rejected.length), tone: 'error' })
  }, [rt, session, site.siteId, canApplyPatientChanges, notify])
  useLoadEffect(applyPatientChanges)

  const refreshAfterSync = useCallback(async () => {
    if (syncSnapshot.lastSuccessAt === lastSyncAtRef.current) return
    lastSyncAtRef.current = syncSnapshot.lastSuccessAt
    if (syncSnapshot.lastSuccessAt) {
      await Promise.all([
        refreshSessionPolicy(),
        refreshCashQueueBadge(),
        refreshFollowUpBadge(),
        applyPatientChanges(),
      ])
    }
  }, [
    syncSnapshot.lastSuccessAt,
    refreshSessionPolicy,
    refreshCashQueueBadge,
    refreshFollowUpBadge,
    applyPatientChanges,
  ])
  useLoadEffect(refreshAfterSync)

  const refreshBadgeOnBillingTab = useCallback(async () => {
    if (tab === 'billing') await refreshCashQueueBadge()
  }, [tab, refreshCashQueueBadge])
  useLoadEffect(refreshBadgeOnBillingTab)

  const refreshBadgeOnHomeTab = useCallback(async () => {
    if (tab === 'home') await refreshFollowUpBadge()
  }, [tab, refreshFollowUpBadge])
  useLoadEffect(refreshBadgeOnHomeTab)

  // A collection, an invoice or a void on this workstation moves the queue at once, sync or not.
  useEffect(() => {
    window.addEventListener(CASH_QUEUE_CHANGED_EVENT, refreshQueue)
    return () => window.removeEventListener(CASH_QUEUE_CHANGED_EVENT, refreshQueue)
  }, [])

  // Behind the inactivity lock the tab coming back reads nothing: the record is refused there.
  const { locked } = useWorkspaceActivity()
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !locked) refreshShell()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [locked])

  const rememberActivePatient = useCallback(
    (i: ModuleIntent) => {
      if (i.kind === 'start-appointment') {
        setActivePatient({ id: i.patient.id, name: formatPatientName(i.patient) })
        return
      }
      if (i.kind === 'open-patient' || i.kind === 'new-prescription') {
        const patientId = i.patientId
        void resolveMerged(rt.repos, patientId).then((p) => {
          if (p) setActivePatient({ id: p.id, name: formatPatientName(p) })
        })
      }
    },
    [rt],
  )

  const nav: ModuleNav = useMemo(
    () => ({
      goTo: (id) => {
        arrive()
        setIntent(null)
        setTab(id)
      },
      dispatch: (i) => {
        rememberActivePatient(i)
        arrive()
        setIntent(i)
        setTab(moduleForIntent(i))
      },
    }),
    [rememberActivePatient],
  )

  function goAccueil() {
    setIntent(null)
    setActivePatient(null)
    setTab('home')
  }

  function goAccount() {
    setIntent(null)
    setTab('account')
  }

  function goSettings() {
    setIntent(null)
    setTab('settings')
  }

  function goHelp() {
    setIntent(null)
    setTab('help')
  }

  // One list for the side column: the day, the visible modules, then Settings for whoever may open
  // it. The column groups and orders them (SideNav.NAV_GROUPS).
  const sideEntries: SideNavEntry[] = [
    { id: 'home', label: S.nav.dashboard, badge: followUpBadge, onPress: goAccueil },
    ...visible.map((m) => ({
      id: m.id,
      label: m.label(S),
      badge: m.id === 'billing' ? cashQueueBadge : 0,
      onPress: () => nav.goTo(m.id),
    })),
    ...(showSettings
      ? [{ id: 'settings' as const, label: S.nav.settings, badge: 0, onPress: goSettings }]
      : []),
  ]

  // A desk-sized screen gets the side column; a tablet or a phone the bar and its menu. One of the
  // two is drawn, never both, so each destination exists once on the page.
  const deskLayout = useMediaQuery(DESK_LAYOUT_QUERY)

  const openShortcuts = useCallback(() => setShortcutsOpen(true), [])
  useShortcutsKey(openShortcuts)
  const openPalette = useCallback(() => setPaletteOpen(true), [])
  useCommandPaletteKey(openPalette)

  const paletteItems = useMemo(
    () =>
      buildCommandPaletteItems({
        availableTabs,
        tabLabel: (id) => resolvePageTitle(id, visible),
        goTo: (id) => {
          if (id === 'home') goAccueil()
          else if (id === 'account') goAccount()
          else if (id === 'settings') goSettings()
          else if (id === 'help') goHelp()
          else nav.goTo(id)
        },
        onSearchPatient: availableTabs.includes('patients') ? () => nav.goTo('patients') : undefined,
        onNewVisit: availableTabs.includes('agenda') ? () => nav.goTo('agenda') : undefined,
      }),
    // nav / go* are stable enough for a palette that rebuilds when tabs change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [availableTabs, visible],
  )

  const activeModule = visible.find((m) => m.id === tab)
  const pageTitle = resolvePageTitle(tab, visible)
  useDocumentTitle(pageTitle, site.name)

  // Which modules are ACTUALLY used. Aggregated counter per module and role, never an
  // individual journey: answers "what to build next" without becoming a
  // snitch on clinical staff, which would destroy trust in the product.
  const activeModuleId = activeModule?.id
  useEffect(() => {
    if (activeModuleId) reportEvent('module.opened', { module: activeModuleId, role })
  }, [activeModuleId, role])

  return (
    <CurrencyProvider currency={site.currency}>
      <div className="flex min-h-dvh">
        {deskLayout ? (
          <SideNav
            siteName={site.name}
            tab={tab}
            entries={sideEntries}
            session={session}
            sync={syncSnapshot}
            storage={storage}
            activePatient={activePatient}
            onOpenActivePatient={() => {
              if (activePatient) {
                nav.dispatch({ kind: 'open-patient', patientId: activePatient.id, resumeVisit: true })
              }
            }}
            onDismissActivePatient={() => setActivePatient(null)}
            onGoHelp={goHelp}
            onGoAccount={goAccount}
            onLogout={() => {
              void onLogout()
            }}
            onShowShortcuts={openShortcuts}
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* First stop of the Tab key: past the bar, straight to the screen (WCAG 2.4.1). It moves
          focus itself rather than following the link, because the path under /pro/ carries the app's routes. */}
          <a
            href="#main-content"
            onClick={(e) => {
              e.preventDefault()
              mainRef.current?.focus()
            }}
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-overlay focus:rounded-md focus:bg-surface focus:px-4 focus:py-2 focus:text-sm focus:text-ink focus:shadow-overlay"
          >
            {S.topBar.skipToContent}
          </a>

          {deskLayout ? null : (
            <TopBar
              siteName={site.name}
              tab={tab}
              visible={visible}
              showSettings={showSettings}
              cashQueueBadge={cashQueueBadge}
              followUpBadge={followUpBadge}
              session={session}
              sync={syncSnapshot}
              storage={storage}
              activePatient={activePatient}
              onOpenActivePatient={() => {
                if (activePatient) {
                  nav.dispatch({ kind: 'open-patient', patientId: activePatient.id, resumeVisit: true })
                }
              }}
              onDismissActivePatient={() => setActivePatient(null)}
              onGoHome={goAccueil}
              onGoModule={(module) => nav.goTo(module)}
              onGoSettings={goSettings}
              onGoAccount={goAccount}
              onGoHelp={goHelp}
              onLogout={() => {
                void onLogout()
              }}
              onShowShortcuts={openShortcuts}
            />
          )}

          <main
            ref={mainRef}
            id="main-content"
            tabIndex={-1}
            className={`mx-auto w-full flex-1 px-4 sm:px-6 lg:px-8 ${tab === 'agenda' ? 'max-w-[90rem] py-4' : 'max-w-5xl py-6'}`}
          >
            {/* The notes: one calm line each, in the order they matter; the empty stack takes no room. */}
            <div className="mb-6 flex flex-col gap-2 empty:hidden">
              {/* Divergence FIRST and exclusive: offering "Retry" for it would send the operator
              straight to the one gesture that makes it worse. */}
              <SyncDivergenceBanner
                sync={syncSnapshot}
                onResume={sessionCan(session, 'admin:sync') ? resumeAfterRollback : undefined}
              />
              {!syncSnapshot.divergence && (
                <SyncErrorBanner
                  sync={syncSnapshot}
                  onRetry={() => void triggerSync()}
                  onReauthenticate={onReauthenticate}
                />
              )}
              {!syncSnapshot.divergence && sessionCan(session, 'admin:sync') ? (
                <SyncReviewBanner
                  sync={syncSnapshot}
                  onOpenReview={() => {
                    goSettings()
                    requestAnimationFrame(() => focusSettingsSection('sync'))
                  }}
                />
              ) : null}
              {/* Offline is the one connectivity state SyncErrorBanner deliberately hides (it is about sync
              failures). On a phone the bar's status folds to a bare icon, so this note is the strong
              offline affordance. Suppressed under divergence, which must own the connectivity
              message alone. */}
              {!syncSnapshot.divergence && <OfflineBanner sync={syncSnapshot} />}
              {unlockServerSessionPending ? (
                <Alert
                  tone="warn"
                  role="alert"
                  icon={<AlertTriangle size={16} className="text-warn" aria-hidden />}
                >
                  <NoteLine
                    action={
                      onDismissUnlockServerSessionPending ? (
                        <NoteAction onPress={onDismissUnlockServerSessionPending}>
                          {S.common.dismiss}
                        </NoteAction>
                      ) : undefined
                    }
                  >
                    {S.lock.serverSessionPending}
                  </NoteLine>
                </Alert>
              ) : null}
              <ClockSkewBanner sync={syncSnapshot} />
              <InstallBanner storage={storage} />
              <AccessEndingBanner user={session.user} site={site} />
              <GlobalRuntimeErrorBanner />
              <ClinicalContentWarning />
              {policyNotice ? (
                <Alert tone="info" icon={<Info size={16} aria-hidden />}>
                  <NoteLine
                    action={
                      <NoteAction onPress={() => setPolicyNotice(false)}>
                        {S.settings.policyDismiss}
                      </NoteAction>
                    }
                  >
                    {S.settings.policyUpdatedBanner}
                  </NoteLine>
                </Alert>
              ) : null}
            </div>

            <ErrorBoundary
              resetKey={tab}
              fallback={<ModuleContentError />}
              module={activeModule?.id}
              userRole={session.user.role}
            >
              {tab === 'help' ? (
                <HelpScreen session={session} site={site} />
              ) : tab === 'account' ? (
                <MyAccountView
                  rt={rt}
                  session={session}
                  onSessionUpdate={(next) => onSessionUpdate?.(next)}
                />
              ) : tab === 'settings' && showSettings ? (
                <SettingsView
                  rt={rt}
                  site={site}
                  session={session}
                  storage={storage}
                  onSiteUpdated={setSite}
                  syncSnapshot={syncSnapshot}
                  onSyncRefresh={refreshStatus}
                  onSyncTrigger={triggerSync}
                  onSessionPolicyRefresh={refreshSessionPolicy}
                />
              ) : activeModule ? (
                <Suspense fallback={<ScreenFallback />}>
                  <activeModule.Screen
                    key={`${activeModule.id}:${visit}`}
                    rt={rt}
                    site={site}
                    session={session}
                    storage={storage}
                    nav={nav}
                    intent={intent && moduleForIntent(intent) === activeModule.id ? intent : null}
                  />
                </Suspense>
              ) : (
                <HomeScreen
                  rt={rt}
                  site={site}
                  session={session}
                  storage={storage}
                  nav={nav}
                  intent={null}
                  onOpenSettings={
                    showSettings
                      ? (section) => {
                          // Settings mounts on the page holding the section asked for.
                          focusSettingsSection(section)
                          goSettings()
                        }
                      : undefined
                  }
                />
              )}
            </ErrorBoundary>
          </main>
        </div>

        {shortcutsOpen ? <KeyboardShortcutsDialog onClose={() => setShortcutsOpen(false)} /> : null}
        {paletteOpen ? (
          <CommandPalette items={paletteItems} onClose={() => setPaletteOpen(false)} />
        ) : null}
      </div>
    </CurrencyProvider>
  )
}

/** Tailwind's `lg`: from here the side column has room beside a screen of content. */
const DESK_LAYOUT_QUERY = '(min-width: 64rem)'

function canAccessSettings(session: Session): boolean {
  return (
    sessionCan(session, 'settings:write') ||
    sessionCan(session, 'admin:users') ||
    sessionCan(session, 'admin:access') ||
    sessionCan(session, 'admin:sync') ||
    sessionCan(session, 'user:manage')
  )
}

function resolvePageTitle(
  tab: WorkspaceTabId,
  visible: ReturnType<typeof selectVisibleModules>,
): string {
  if (tab === 'home') return S.nav.dashboard
  if (tab === 'account') return S.account.title
  if (tab === 'help') return S.nav.help
  if (tab === 'settings') return S.nav.settings
  const module = visible.find((m) => m.id === tab)
  return module ? module.label(S) : S.nav.dashboard
}

function ModuleContentError() {
  return (
    <div role="alert" className="flex max-w-xl flex-col items-start gap-4 py-12">
      <div className="flex flex-col gap-1">
        <p className="text-lg font-semibold text-ink">{S.errors.moduleLoadTitle}</p>
        <p className="text-sm text-muted">{S.errors.moduleLoadBody}</p>
      </div>
      <Button variant="primary" onPress={() => window.location.reload()}>
        {S.errors.reload}
      </Button>
    </div>
  )
}
