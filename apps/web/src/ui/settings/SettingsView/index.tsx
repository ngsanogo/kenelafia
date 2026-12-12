import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import { Card } from '@/ui/common/primitives'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import { StaffPrivacyNotice } from '@/ui/common/StaffPrivacyNotice'
import { AuditPanel } from '../AuditPanel'
import { AccessAttestationPanel } from '../AccessAttestationPanel'
import { EmergencyAccessPanel } from '../EmergencyAccessPanel'
import { PatientImportPanel } from '../PatientImportPanel'
import { StabilityPanel } from '../StabilityPanel'
import { PrescriptionAlertsPanel } from '../PrescriptionAlertsPanel'
import { ClinicalContentPanel } from '../ClinicalContentPanel'
import { WorkstationFoundationsCard } from '../WorkstationFoundationsCard'
import { BookingLinkPanel } from '../BookingLinkPanel'
import { FacilityClockPanel } from '../FacilityClockPanel'
import { VerificationDocumentsPanel } from '../VerificationDocumentsPanel'
import { canDepositVerificationDocuments } from '../verificationDesk'
import { UncodedTermsPanel } from '../UncodedTermsPanel'
import { BackupPanel } from '../BackupPanel'
import { DurabilityPanel } from '../DurabilityPanel'
import { SubscriptionPanel } from '../SubscriptionPanel'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { resolveModuleFlags } from '@kenelafia/api-contract'
import type { StorageStatus } from '@/app/persist'
import { SyncPanel } from '../SyncPanel'
import { SecurityPanel } from '../SecurityPanel'
import { UsersPanel } from '../UsersPanel'
import { IntegrationsPanel } from '../IntegrationsPanel'
import { SubjectRightsPanel } from '../SubjectRightsPanel'
import { EcosystemMembershipCard } from '@/ecosystem/EcosystemMembershipCard'
import { demoToolsEnabled, isDemoBootstrapEnabled } from '@/demo/config'
import DemoDataPanel from '../DemoDataPanel'
import type { SyncEngineSnapshot } from '@/sync/engine'
import type { SyncReport } from '@/sync/syncNow'
import { retryImport } from '@/ui/shell/lazyWithRetry'
import { SETTINGS_FOCUS_EVENT, pageOfPendingSection, scrollToSection, takePendingSection } from './focus'
import { SETTINGS_PAGES, SettingsPagesNav, type SettingsPageId } from './SettingsPagesNav'
import { SiteIdentityPanel } from './SiteIdentityPanel'
import { ProgramsPanel } from './ProgramsPanel'
import { SiteContactPanel } from './SiteContactPanel'
import { AgendaHoursPanel } from './AgendaHoursPanel'
import { Dhis2ConfigPanel } from './Dhis2ConfigPanel'
import { FacilityLocalePanel } from './FacilityLocalePanel'

export { focusSettingsSection } from './focus'
export type { SettingsPageId }

/**
 * The design-system gallery is a developer bench (`pnpm dev` only). The demo is the product:
 * it must not ship Settings chrome the production build lacks. Vite folds this to
 * `null` outside DEV, so a demo/production build emits no gallery chunk.
 */
const DesignSystemGallery = import.meta.env.DEV
  ? lazy(() => import('../DesignSystemGallery').then((m) => ({ default: m.DesignSystemGallery })))
  : null

/**
 * What patients are offered — visit motives, hours, booking rules — and the text messages they get
 * load when Settings opens, not with the app: a desk opens them seldom, and every workstation
 * downloads the app's entry at each start (bundle budget).
 */
const AgendaSetupSection = lazy(() =>
  retryImport(() => import('../AgendaSetupSection')).then((m) => ({ default: m.AgendaSetupSection })),
)
const SmsSection = lazy(() =>
  retryImport(() => import('../SmsSection')).then((m) => ({ default: m.SmsSection })),
)

/** One panel: the page it belongs to, and what it renders. */
interface SettingsSection {
  id: string
  page: SettingsPageId
  show: boolean
  content: ReactNode
}

/**
 * Facility settings, as pages: the facility, the agenda and online booking, patient
 * texts, the team, care content, data, and technical diagnostics. Each page holds the sections this
 * person may see; the permission that shows a section is the one that lists its page, so the list
 * never names a page that would open empty.
 */
export function SettingsView({
  rt,
  site: initialSite,
  session,
  storage,
  onSiteUpdated,
  syncSnapshot,
  onSyncRefresh,
  onSyncTrigger,
  onSessionPolicyRefresh,
}: {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  storage: StorageStatus | null
  onSiteUpdated: (site: SiteSingleton) => void
  syncSnapshot: SyncEngineSnapshot
  onSyncRefresh: () => Promise<void>
  onSyncTrigger: () => Promise<SyncReport | null>
  onSessionPolicyRefresh?: () => void | Promise<void>
}) {
  const canWrite = sessionCan(session, 'settings:write')
  const canAudit = sessionCan(session, 'access-log:read')
  const canAdminUsers = sessionCan(session, 'admin:users') || sessionCan(session, 'user:manage')
  const canAdminSync = sessionCan(session, 'admin:sync') || canWrite
  const canBackup = sessionCan(session, 'data:export') || sessionCan(session, 'data:import') || canWrite
  // A section about a module the facility does not run is not shown.
  const modules = resolveModuleFlags(initialSite)
  // `canWrite` alone is not enough: permission says who may write, not whether the tool belongs
  // here — on a real site an administrator would otherwise see "load demo data" and could inject
  // fake patients into a real chart list. `demoToolsEnabled()` answers that.
  // The live demo (`VITE_DEMO_BOOTSTRAP`) hides the load panel: it is already seeded at boot and
  // must match production Settings. DEV and the enrollment E2E bench still need the button.
  const demoTools = demoToolsEnabled()
  const developerBenches = demoTools && import.meta.env.DEV
  const seedBench = demoTools && !isDemoBootstrapEnabled()
  const [auditRefresh, setAuditRefresh] = useState(0)
  const bumpAudit = useCallback(() => setAuditRefresh((n) => n + 1), [])
  const [accountsRead, setAccountsRead] = useState(0)
  const bumpAccounts = useCallback(() => setAccountsRead((n) => n + 1), [])

  async function handleSessionPolicyRefresh() {
    await onSessionPolicyRefresh?.()
    bumpAudit()
  }

  const role = session.user.role
  const allSections: SettingsSection[] = [
    {
      id: 'site',
      page: 'facility',
      show: true,
      content: <SiteIdentityPanel site={initialSite} />,
    },
    {
      id: 'booking',
      page: 'agenda',
      show: sessionCan(session, 'appointment:write'),
      content: <BookingLinkPanel siteId={initialSite.siteId} verified={initialSite.verified === true} />,
    },
    {
      id: 'agenda-setup',
      page: 'agenda',
      show: sessionCan(session, 'agenda:configure'),
      content: (
        <Suspense fallback={<ListSkeleton rows={3} />}>
          <AgendaSetupSection
            rt={rt}
            session={session}
            site={initialSite}
            onSiteUpdated={onSiteUpdated}
          />
        </Suspense>
      ),
    },
    {
      id: 'sms',
      page: 'messages',
      show: sessionCan(session, 'appointment:write'),
      content: (
        <Suspense fallback={<ListSkeleton rows={3} />}>
          <SmsSection rt={rt} session={session} site={initialSite} onSiteUpdated={onSiteUpdated} />
        </Suspense>
      ),
    },
    {
      id: 'verification',
      page: 'facility',
      show: canDepositVerificationDocuments(session, initialSite.siteId),
      content: (
        <VerificationDocumentsPanel
          siteId={initialSite.siteId}
          verified={initialSite.verified === true}
        />
      ),
    },
    {
      id: 'contact',
      page: 'facility',
      show: true,
      content: (
        <SiteContactPanel
          rt={rt}
          site={initialSite}
          canWrite={canWrite}
          role={role}
          onSiteUpdated={onSiteUpdated}
        />
      ),
    },
    {
      id: 'locale',
      page: 'facility',
      show: canWrite,
      content: (
        <FacilityLocalePanel rt={rt} site={initialSite} role={role} onSiteUpdated={onSiteUpdated} />
      ),
    },
    {
      id: 'clock',
      page: 'facility',
      show: canWrite,
      content: (
        <FacilityClockPanel rt={rt} site={initialSite} role={role} onSiteUpdated={onSiteUpdated} />
      ),
    },
    {
      id: 'hours',
      page: 'agenda',
      show: canWrite && modules.agenda,
      content: <AgendaHoursPanel rt={rt} site={initialSite} role={role} onSiteUpdated={onSiteUpdated} />,
    },
    {
      // The DHIS2 mapping feeds the Statistics export, which only a site with that module opens.
      id: 'dhis2',
      page: 'care',
      show: canWrite && modules.analytics,
      content: <Dhis2ConfigPanel rt={rt} site={initialSite} role={role} onSiteUpdated={onSiteUpdated} />,
    },
    {
      // The term-coding queue: curation of recorded diagnoses, guarded like the repository does.
      id: 'terms',
      page: 'care',
      show: sessionCan(session, 'clinical:write'),
      content: <UncodedTermsPanel rt={rt} ctx={session.ctx} />,
    },
    {
      id: 'users',
      page: 'team',
      show: canAdminUsers,
      content: (
        <UsersPanel
          rt={rt}
          session={session}
          onSessionPolicyRefresh={handleSessionPolicyRefresh}
          onPolicySaved={bumpAudit}
          onAccountsRead={bumpAccounts}
        />
      ),
    },
    {
      id: 'membership',
      page: 'team',
      show: modules.portal && sessionCan(session, 'user:manage'),
      content: (
        <EcosystemMembershipCard rt={rt} siteId={initialSite.siteId} accountsRead={accountsRead} />
      ),
    },
    {
      id: 'programs',
      page: 'care',
      show: canWrite && modules.record,
      content: <ProgramsPanel rt={rt} site={initialSite} role={role} onSiteUpdated={onSiteUpdated} />,
    },
    {
      // The panels below gate themselves on the same permissions; the contents repeat the gate so
      // they never link to a section that renders nothing.
      id: 'security',
      page: 'team',
      show: canWrite,
      content: (
        <SecurityPanel rt={rt} site={initialSite} session={session} onSiteUpdated={onSiteUpdated} />
      ),
    },
    {
      id: 'integrations',
      page: 'data',
      show: canWrite,
      content: <IntegrationsPanel siteId={initialSite.siteId} session={session} />,
    },
    {
      id: 'rights',
      page: 'data',
      show: sessionCan(session, 'patient:delete'),
      content: <SubjectRightsPanel rt={rt} siteId={initialSite.siteId} session={session} />,
    },
    {
      id: 'data-protection',
      page: 'data',
      show: true,
      content: (
        <Card title={S.staffPrivacy.settingsTitle} description={S.staffPrivacy.settingsHint}>
          <StaffPrivacyNotice />
        </Card>
      ),
    },
    {
      // The facility's contract as the operator recorded it: the administrator's.
      id: 'subscription',
      page: 'subscription',
      show: canWrite,
      content: <SubscriptionPanel siteId={initialSite.siteId} />,
    },
    {
      id: 'design-system',
      page: 'technical',
      show: developerBenches && DesignSystemGallery !== null,
      content: DesignSystemGallery ? (
        <Suspense fallback={<ListSkeleton rows={3} />}>
          <DesignSystemGallery />
        </Suspense>
      ) : null,
    },
    {
      id: 'demo-data',
      page: 'technical',
      show: seedBench && canWrite,
      content: <DemoDataPanel rt={rt} session={session} />,
    },
    {
      id: 'import',
      page: 'data',
      show: canWrite,
      content: <PatientImportPanel rt={rt} session={session} />,
    },
    {
      id: 'sync',
      page: 'technical',
      show: canAdminSync,
      content: (
        <SyncPanel
          rt={rt}
          site={initialSite}
          syncSnapshot={syncSnapshot}
          onRefresh={onSyncRefresh}
          onSyncTrigger={onSyncTrigger}
        />
      ),
    },
    {
      id: 'clinical-content',
      page: 'technical',
      show: canAdminSync && modules.record,
      content: <ClinicalContentPanel />,
    },
    {
      id: 'prescription-alerts',
      page: 'technical',
      show: canAdminSync && modules.prescription,
      content: <PrescriptionAlertsPanel siteId={initialSite.siteId} />,
    },
    {
      id: 'stability',
      page: 'technical',
      show: canAdminSync,
      content: <StabilityPanel rt={rt} siteId={initialSite.siteId} />,
    },
    {
      id: 'workstation',
      page: 'technical',
      show: canAdminSync,
      content: (
        <WorkstationFoundationsCard rt={rt} site={initialSite} session={session} storage={storage} />
      ),
    },
    {
      id: 'backup',
      page: 'data',
      show: canBackup,
      content: <BackupPanel rt={rt} session={session} />,
    },
    {
      id: 'durability',
      page: 'technical',
      show: canAdminSync,
      content: <DurabilityPanel rt={rt} />,
    },
    {
      id: 'audit',
      page: 'data',
      show: canAudit,
      content: <AuditPanel rt={rt} refreshKey={auditRefresh} session={session} />,
    },
    {
      id: 'emergency-access',
      page: 'team',
      show: modules.record && sessionCan(session, 'admin:access'),
      content: <EmergencyAccessPanel site={initialSite} session={session} rt={rt} />,
    },
    {
      id: 'attestation',
      page: 'team',
      show: sessionCan(session, 'admin:access'),
      content: <AccessAttestationPanel site={initialSite} session={session} rt={rt} />,
    },
  ]
  const sections = allSections.filter((section) => section.show)

  const pages = SETTINGS_PAGES.filter((page) => sections.some((x) => x.page === page))
  const [page, setPage] = useState<SettingsPageId>(
    () => pageOfPendingSection(sections) ?? pages[0] ?? 'facility',
  )
  const shown = sections.filter((section) => section.page === page)

  // A banner elsewhere in the workspace may ask for one section (the sync review queue): open its
  // page, then bring the section into view once it is rendered.
  const [focusRequest, setFocusRequest] = useState<string | null>(() => takePendingSection())
  useEffect(() => {
    const onFocus = (event: Event) => {
      const id = (event as CustomEvent<string>).detail
      const target = sections.find((x) => x.id === id)
      if (!target) return
      setPage(target.page)
      setFocusRequest(id)
    }
    window.addEventListener(SETTINGS_FOCUS_EVENT, onFocus)
    return () => window.removeEventListener(SETTINGS_FOCUS_EVENT, onFocus)
  }, [sections])
  useEffect(() => {
    if (!focusRequest) return
    scrollToSection(focusRequest)
    setFocusRequest(null)
  }, [focusRequest, page])

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-xl font-semibold text-ink">{S.nav.settings}</h1>
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:gap-10">
        <SettingsPagesNav pages={pages} current={page} onSelect={setPage} />
        <div className="flex min-w-0 flex-1 flex-col gap-10">
          <header>
            <h2 className="text-lg font-semibold text-ink">{S.settings.pages[page].title}</h2>
            <p className="mt-1 text-sm text-muted">{S.settings.pages[page].hint}</p>
          </header>
          {shown.map((section) => (
            // `scroll-mt-20` keeps the section's heading clear of a sticky bar after a jump.
            <div key={section.id} id={`settings-${section.id}`} className="scroll-mt-20">
              {section.content}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
