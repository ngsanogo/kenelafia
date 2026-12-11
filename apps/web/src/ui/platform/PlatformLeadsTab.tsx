import { useCallback, useState } from 'react'
import { AlertTriangle, Inbox, Mail, Phone } from 'lucide-react'
import {
  LEAD_STATUSES,
  type LeadStatus,
  type PlatformPlan,
  type SalesLead,
} from '@kenelafia/api-contract'
import { PlatformHttpError, listPlatformLeads, setPlatformLeadStatus } from '@/api/platform'
import { S, fmt } from '@/i18n'
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  SectionHeading,
  SegmentedControl,
} from '@/ui/common/primitives'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'

type LeadFilter = LeadStatus | 'all'

/**
 * Prospects' demo requests, newest first, by status: new ones first. A request moves to
 * contacted or declined on the operator's word, and becomes a facility through the creation form
 * it prefills — the server converts it in the same act.
 */
export function PlatformLeadsTab({
  plans,
  onCreateSite,
  onSessionExpired,
  onChanged,
}: {
  plans: readonly PlatformPlan[]
  onCreateSite: (lead: SalesLead) => void
  onSessionExpired: () => void
  /** A status changed: the tab's count of new requests may have moved. */
  onChanged: () => void
}) {
  const [filter, setFilter] = useState<LeadFilter>('new')
  const [leads, setLeads] = useState<SalesLead[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await listPlatformLeads(filter === 'all' ? null : filter)
      setLeads(res.leads)
    } catch (err) {
      if (err instanceof PlatformHttpError && err.status === 401) {
        onSessionExpired()
        return
      }
      setLeads([])
      setError(S.platform.leads.loadError)
    }
  }, [filter, onSessionExpired])
  useLoadEffect(load)

  async function move(lead: SalesLead, status: LeadStatus) {
    setError(null)
    try {
      await setPlatformLeadStatus(lead.id, status)
      onChanged()
      await load()
    } catch {
      setError(S.platform.console.actionError)
    }
  }

  const planName = (id: string | null) => plans.find((p) => p.id === id)?.name ?? id

  return (
    <section className="flex flex-col gap-4">
      <SectionHeading title={S.platform.leads.title} description={S.platform.leads.hint} />
      <SegmentedControl<LeadFilter>
        aria-label={S.platform.leads.filterLabel}
        selected={filter}
        onSelect={setFilter}
        options={[
          ...LEAD_STATUSES.map((id) => ({ id, label: S.platform.leads.filter[id] })),
          { id: 'all' as const, label: S.platform.leads.filterAll },
        ]}
      />
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}
      {leads === null ? (
        <ListSkeleton rows={3} />
      ) : leads.length === 0 ? (
        <EmptyState icon={<Inbox size={32} />} title={S.platform.leads.empty} />
      ) : (
        <ul className="flex flex-col divide-y divide-line border-y border-line">
          {leads.map((lead) => (
            <li key={lead.id} className="flex flex-col gap-2 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-base font-semibold break-words text-ink">{lead.facilityName}</h3>
                <span className="inline-flex items-center gap-2 text-sm text-muted">
                  <Badge tone={lead.status === 'new' ? 'primary' : 'default'}>
                    {S.platform.leads.status[lead.status]}
                  </Badge>
                  {fmt(S.platform.leads.received, { date: formatRecordedDate(lead.createdAt) })}
                </span>
              </div>
              <p className="text-sm text-ink">
                {lead.contactName} · {[lead.city, lead.country].filter(Boolean).join(', ')}
                {lead.practitionerCount !== null
                  ? ` · ${fmt(S.platform.leads.practitioners, { count: String(lead.practitionerCount) })}`
                  : ''}
              </p>
              <p className="flex flex-wrap gap-4 text-sm">
                <a
                  href={`tel:${lead.phone.replace(/\s/g, '')}`}
                  className="inline-flex items-center gap-1 text-accent"
                >
                  <Phone size={16} aria-hidden />
                  {lead.phone}
                </a>
                {lead.email ? (
                  <a
                    href={`mailto:${lead.email}`}
                    className="inline-flex items-center gap-1 text-accent"
                  >
                    <Mail size={16} aria-hidden />
                    {lead.email}
                  </a>
                ) : null}
              </p>
              {lead.planId ? (
                <p className="text-sm text-muted">
                  {fmt(S.platform.leads.planWanted, { plan: planName(lead.planId) ?? '' })}
                </p>
              ) : null}
              {lead.message ? (
                <p className="text-sm whitespace-pre-line break-words text-ink">{lead.message}</p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {lead.siteId ? (
                  <p className="text-sm text-muted">
                    {fmt(S.platform.leads.convertedTo, { siteId: lead.siteId })}
                  </p>
                ) : (
                  <Button variant="primary" onPress={() => onCreateSite(lead)}>
                    {S.platform.leads.createSite}
                  </Button>
                )}
                {lead.status === 'new' ? (
                  <Button onPress={() => void move(lead, 'contacted')}>
                    {S.platform.leads.markContacted}
                  </Button>
                ) : null}
                {lead.status === 'new' || lead.status === 'contacted' ? (
                  <Button variant="quiet" onPress={() => void move(lead, 'declined')}>
                    {S.platform.leads.decline}
                  </Button>
                ) : null}
                {lead.status === 'declined' ? (
                  <Button variant="quiet" onPress={() => void move(lead, 'contacted')}>
                    {S.platform.leads.reopen}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
