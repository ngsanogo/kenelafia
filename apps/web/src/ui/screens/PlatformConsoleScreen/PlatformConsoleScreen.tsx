import { useCallback, useState } from 'react'
import { AlertTriangle, LogOut } from 'lucide-react'
import type { CreateSiteResponse, PlatformPlan, SalesLead, SiteSummary } from '@kenelafia/api-contract'
import { Alert, Button, TabPanel, TabStrip } from '@/ui/common/primitives'
import { S } from '@/i18n'
import {
  PlatformHttpError,
  activatePlatformSite,
  deletePlatformSite,
  listPlatformLeads,
  listPlatformPlans,
  listPlatformSites,
  platformLogout,
  regeneratePlatformInstallationKey,
  suspendPlatformSite,
  verifyPlatformSite,
} from '@/api/platform'
import { leavePlatformConsole } from '@/app/platformRouting'
import { useLoadEffect } from '../../common/useLoadEffect'
import { PlatformLeadsTab } from '@/ui/platform/PlatformLeadsTab'
import { PlatformPlansTab } from '@/ui/platform/PlatformPlansTab'
import { PlatformHealthTab } from '@/ui/platform/PlatformHealthTab'
import { NO_SITE_FILTER, type SiteFilter } from '@/ui/platform/siteFilter'
import { PrintWelcomeSheet } from '@/reports/PrintWelcomeSheet'
import { ConsolePage } from './ConsolePage'
import { CreateSiteForm } from './CreateSiteForm'
import { PlatformSitesTab, type RowPanel } from './PlatformSitesTab'
import { CreatedSiteReveal, RegeneratedKeyReveal } from './siteKeyReveals'

type ConsoleTab = 'sites' | 'leads' | 'plans' | 'health'

/**
 * Operator console (`/pro/platform`): sites, leads, plans, health. Row panels unfold under the row;
 * suspend / regenerate key / delete need a second confirming click.
 */
export function PlatformConsoleScreen({ onLogout }: { onLogout: () => void }) {
  const [tab, setTab] = useState<ConsoleTab>('sites')
  const [sites, setSites] = useState<SiteSummary[]>([])
  const [plans, setPlans] = useState<PlatformPlan[]>([])
  const [newLeads, setNewLeads] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<SiteFilter>(NO_SITE_FILTER)
  // null = closed; 'blank' = empty create; SalesLead = prefilled from that request.
  const [createFrom, setCreateFrom] = useState<SalesLead | 'blank' | null>(null)
  const [created, setCreated] = useState<CreateSiteResponse | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [confirmSuspend, setConfirmSuspend] = useState<string | null>(null)
  const [confirmRegen, setConfirmRegen] = useState<string | null>(null)
  const [open, setOpen] = useState<{ siteId: string; panel: RowPanel } | null>(null)
  const [welcomeFor, setWelcomeFor] = useState<SiteSummary | null>(null)
  const [regenerated, setRegenerated] = useState<{ name: string; installationKey: string } | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [siteList, planList, leadList] = await Promise.all([
        listPlatformSites(),
        listPlatformPlans(),
        listPlatformLeads('new'),
      ])
      setSites(siteList.sites)
      setPlans(planList.plans)
      setNewLeads(leadList.leads.length)
    } catch (err) {
      if (err instanceof PlatformHttpError && err.status === 401) {
        onLogout()
        return
      }
      setError(S.platform.console.loadError)
    } finally {
      setLoading(false)
    }
  }, [onLogout])

  useLoadEffect(refresh)

  function handleLogout() {
    // Clear local session immediately; server revocation is best-effort in the background.
    void platformLogout()
    onLogout()
  }

  function toggle(siteId: string, panel: RowPanel) {
    setOpen((current) =>
      current?.siteId === siteId && current.panel === panel ? null : { siteId, panel },
    )
  }

  async function toggleSuspend(site: SiteSummary) {
    setError(null)
    setConfirmSuspend(null)
    try {
      if (site.status === 'active') await suspendPlatformSite(site.siteId)
      else await activatePlatformSite(site.siteId)
      await refresh()
    } catch {
      setError(S.platform.console.actionError)
    }
  }

  async function handleVerify(site: SiteSummary) {
    setError(null)
    try {
      await verifyPlatformSite(site.siteId)
      await refresh()
    } catch (err) {
      if (err instanceof PlatformHttpError && err.code === 'site.verification_documents_required') {
        setOpen({ siteId: site.siteId, panel: 'docs' })
        setError(S.platform.console.verifyNeedsDocs)
        return
      }
      setError(S.platform.console.actionError)
    }
  }

  // Mint a replacement installation key (lost before first enrolment); show it once.
  async function handleRegenerate(site: SiteSummary) {
    setError(null)
    setConfirmRegen(null)
    try {
      const res = await regeneratePlatformInstallationKey(site.siteId)
      setRegenerated({ name: site.name, installationKey: res.installationKey })
      await refresh()
    } catch {
      setError(S.platform.console.actionError)
    }
  }

  async function handleDelete(siteId: string) {
    setError(null)
    try {
      await deletePlatformSite(siteId)
      setConfirmDelete(null)
      await refresh()
    } catch {
      setError(S.platform.console.actionError)
    }
  }

  if (welcomeFor) {
    return <PrintWelcomeSheet site={welcomeFor} onClose={() => setWelcomeFor(null)} />
  }

  if (created) {
    return <CreatedSiteReveal created={created} onDone={() => setCreated(null)} />
  }

  if (regenerated) {
    return <RegeneratedKeyReveal regenerated={regenerated} onDone={() => setRegenerated(null)} />
  }

  if (createFrom) {
    return (
      <CreateSiteForm
        lead={createFrom === 'blank' ? null : createFrom}
        plans={plans}
        onCancel={() => setCreateFrom(null)}
        onCreated={(res) => {
          setCreateFrom(null)
          setCreated(res)
          void refresh()
        }}
      />
    )
  }

  return (
    <ConsolePage>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">{S.platform.console.title}</h1>
          <p className="mt-1 text-muted">{S.platform.console.subtitle}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="quiet" onPress={leavePlatformConsole}>
            {S.platform.backToApp}
          </Button>
          <Button variant="quiet" onPress={() => handleLogout()}>
            <LogOut size={16} aria-hidden />
            {S.platform.console.logout}
          </Button>
        </div>
      </header>

      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}

      <TabStrip<ConsoleTab>
        aria-label={S.platform.tabs.label}
        selected={tab}
        onSelect={setTab}
        tabs={[
          { id: 'sites', label: S.platform.tabs.sites },
          { id: 'leads', label: S.platform.tabs.leads, ...(newLeads > 0 ? { badge: newLeads } : {}) },
          { id: 'plans', label: S.platform.tabs.plans },
          { id: 'health', label: S.platform.tabs.health },
        ]}
      />

      <TabPanel tabId="leads" selected={tab}>
        <PlatformLeadsTab
          plans={plans}
          onCreateSite={(lead) => setCreateFrom(lead)}
          onSessionExpired={onLogout}
          onChanged={() => void refresh()}
        />
      </TabPanel>

      <TabPanel tabId="plans" selected={tab}>
        <PlatformPlansTab plans={plans} onChanged={refresh} />
      </TabPanel>

      <TabPanel tabId="health" selected={tab}>
        <PlatformHealthTab />
      </TabPanel>

      <TabPanel tabId="sites" selected={tab} className="flex flex-col gap-4">
        <PlatformSitesTab
          loading={loading}
          sites={sites}
          plans={plans}
          filter={filter}
          setFilter={setFilter}
          open={open}
          toggle={toggle}
          setOpen={setOpen}
          confirmDelete={confirmDelete}
          setConfirmDelete={setConfirmDelete}
          confirmSuspend={confirmSuspend}
          setConfirmSuspend={setConfirmSuspend}
          confirmRegen={confirmRegen}
          setConfirmRegen={setConfirmRegen}
          onCreateBlank={() => setCreateFrom('blank')}
          onWelcomePrint={setWelcomeFor}
          onLogout={onLogout}
          refresh={refresh}
          setError={setError}
          onVerify={handleVerify}
          onRegenerate={handleRegenerate}
          onToggleSuspend={toggleSuspend}
          onDelete={handleDelete}
        />
      </TabPanel>
    </ConsolePage>
  )
}
