import type { Dispatch, SetStateAction } from 'react'
import { Building2, Plus } from 'lucide-react'
import type { PlatformPlan, SiteSummary } from '@kenelafia/api-contract'
import { Button, EmptyState, Field, NativeSelect, Table, TH_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { filterSites, type SiteFilter } from '@/ui/platform/siteFilter'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { todayLocalIso } from '@/core/clock'
import { SiteRow } from './SiteRow'
import type { RowPanel } from './types'

export type { RowPanel }

export function PlatformSitesTab({
  loading,
  sites,
  plans,
  filter,
  setFilter,
  open,
  toggle,
  setOpen,
  confirmDelete,
  setConfirmDelete,
  confirmSuspend,
  setConfirmSuspend,
  confirmRegen,
  setConfirmRegen,
  onCreateBlank,
  onWelcomePrint,
  onLogout,
  refresh,
  setError,
  onVerify,
  onRegenerate,
  onToggleSuspend,
  onDelete,
}: {
  loading: boolean
  sites: SiteSummary[]
  plans: PlatformPlan[]
  filter: SiteFilter
  setFilter: Dispatch<SetStateAction<SiteFilter>>
  open: { siteId: string; panel: RowPanel } | null
  toggle: (siteId: string, panel: RowPanel) => void
  setOpen: Dispatch<SetStateAction<{ siteId: string; panel: RowPanel } | null>>
  confirmDelete: string | null
  setConfirmDelete: Dispatch<SetStateAction<string | null>>
  confirmSuspend: string | null
  setConfirmSuspend: Dispatch<SetStateAction<string | null>>
  confirmRegen: string | null
  setConfirmRegen: Dispatch<SetStateAction<string | null>>
  onCreateBlank: () => void
  onWelcomePrint: (site: SiteSummary) => void
  onLogout: () => void
  refresh: () => Promise<void>
  setError: Dispatch<SetStateAction<string | null>>
  onVerify: (site: SiteSummary) => Promise<void>
  onRegenerate: (site: SiteSummary) => Promise<void>
  onToggleSuspend: (site: SiteSummary) => Promise<void>
  onDelete: (siteId: string) => Promise<void>
}) {
  const shown = filterSites(sites, filter)
  const today = todayLocalIso()
  const planName = (id: string | null) =>
    id === null ? S.platform.sites.noPlan : (plans.find((p) => p.id === id)?.name ?? id)

  return (
    <>
      <Button variant="primary" className="self-start" onPress={onCreateBlank}>
        <Plus size={16} aria-hidden />
        {S.platform.console.createSite}
      </Button>

      <div className="grid gap-4 sm:grid-cols-[minmax(16rem,2fr)_1fr_1fr_1fr]">
        <Field
          label={S.platform.sites.search}
          type="search"
          placeholder={S.platform.sites.searchPlaceholder}
          value={filter.query}
          onChange={(query) => setFilter((f) => ({ ...f, query }))}
        />
        <NativeSelect
          label={S.platform.sites.filterStatus}
          value={filter.status}
          onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value as SiteFilter['status'] }))}
        >
          <option value="all">{S.platform.sites.all}</option>
          <option value="active">{S.platform.console.statusActive}</option>
          <option value="suspended">{S.platform.console.statusSuspended}</option>
        </NativeSelect>
        <NativeSelect
          label={S.platform.sites.filterVerification}
          value={filter.verification}
          onChange={(e) =>
            setFilter((f) => ({ ...f, verification: e.target.value as SiteFilter['verification'] }))
          }
        >
          <option value="all">{S.platform.sites.all}</option>
          <option value="verified">{S.platform.console.statusVerified}</option>
          <option value="unverified">{S.platform.console.statusUnverified}</option>
        </NativeSelect>
        <NativeSelect
          label={S.platform.sites.filterPlan}
          value={filter.plan}
          onChange={(e) => setFilter((f) => ({ ...f, plan: e.target.value }))}
        >
          <option value="all">{S.platform.sites.all}</option>
          <option value="none">{S.platform.sites.noPlan}</option>
          {plans.map((plan) => (
            <option key={plan.id} value={plan.id}>
              {plan.name}
            </option>
          ))}
        </NativeSelect>
      </div>

      {loading ? (
        <ListSkeleton rows={3} />
      ) : sites.length === 0 ? (
        <EmptyState icon={<Building2 size={32} />} title={S.platform.console.empty} />
      ) : (
        <>
          <p role="status" className="text-sm text-muted">
            {fmt(S.platform.sites.count, { count: String(shown.length), total: String(sites.length) })}
          </p>
          {shown.length === 0 ? (
            <p className="text-base text-muted">{S.platform.sites.noMatch}</p>
          ) : (
            <Table caption={S.platform.console.sitesCaption} captionHidden>
              <thead>
                <tr>
                  <th scope="col" className={TH_CLASS}>
                    {S.platform.created.siteName}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.platform.console.colStatus}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.platform.console.colVerification}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.platform.console.documentsTitle}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.platform.sites.colContract}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.platform.create.adminSection}
                  </th>
                  <th scope="col" className={`${TH_CLASS} text-right`}>
                    {S.platform.console.colDevices}
                  </th>
                  <th scope="col" className={TH_CLASS}>
                    {S.platform.console.entitlementsTitle}
                  </th>
                  <th scope="col" className={`${TH_CLASS} text-right`}>
                    {S.platform.console.colActions}
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((site) => (
                  <SiteRow
                    key={site.siteId}
                    site={site}
                    plans={plans}
                    today={today}
                    planName={planName}
                    panel={open?.siteId === site.siteId ? open.panel : null}
                    toggle={toggle}
                    setOpen={setOpen}
                    confirmDelete={confirmDelete}
                    setConfirmDelete={setConfirmDelete}
                    confirmSuspend={confirmSuspend}
                    setConfirmSuspend={setConfirmSuspend}
                    confirmRegen={confirmRegen}
                    setConfirmRegen={setConfirmRegen}
                    onWelcomePrint={onWelcomePrint}
                    onLogout={onLogout}
                    refresh={refresh}
                    setError={setError}
                    onVerify={onVerify}
                    onRegenerate={onRegenerate}
                    onToggleSuspend={onToggleSuspend}
                    onDelete={onDelete}
                  />
                ))}
              </tbody>
            </Table>
          )}
        </>
      )}
    </>
  )
}
