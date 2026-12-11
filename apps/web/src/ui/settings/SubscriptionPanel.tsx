import { useCallback, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import {
  subscriptionState,
  type FacilitySubscriptionResponse,
  type ModuleId,
} from '@kenelafia/api-contract'
import { readSupportContact } from '@kenelafia/i18n/appConfig'
import { S, fmt } from '@/i18n'
import { createSyncFetch, readProblem } from '@/sync/config'
import { todayLocalIso } from '@/core/clock'
import { Alert, Card } from '@/ui/common/primitives'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import {
  moduleLabel,
  planPrice,
  subscriptionNeedsAttention,
  subscriptionStateLabel,
} from '@/ui/platform/contractLabels'

async function loadSubscription(siteId: string): Promise<FacilitySubscriptionResponse> {
  const res = await createSyncFetch({ siteId })('/api/v1/facility/subscription')
  if (!res.ok) throw new Error((await readProblem(res)).code)
  return (await res.json()) as FacilitySubscriptionResponse
}

/**
 * Operator contract for this facility (offer, dates, clinician limit, SMS credit). Read from the
 * server each time, never cached; shown but not enforced — an ended trial or over-limit blocks nothing.
 */
export function SubscriptionPanel({ siteId }: { siteId: string }) {
  const load = useCallback(() => loadSubscription(siteId), [siteId])
  const { data, loadError, reload } = useLoadable(load, {
    fallbackMessage: S.settings.subscription.loadError,
  })
  const T = S.settings.subscription

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (!data) return <ListSkeleton rows={4} />

  const state = subscriptionState(data, todayLocalIso())
  const { plan, clinicians } = data
  const over = clinicians.limit !== null && clinicians.active > clinicians.limit
  const contact = [data.billingContact.name, data.billingContact.phone, data.billingContact.email]
    .filter(Boolean)
    .join(' · ')

  return (
    <Card title={T.title} description={T.hint} bodyClassName="flex flex-col gap-6">
      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-[minmax(10rem,auto)_1fr]">
        <Row label={T.plan}>
          {plan ? (
            <>
              <span className="font-medium">{plan.name}</span>
              {plan.tagline ? <span className="block text-muted">{plan.tagline}</span> : null}
              <span className="block tabular-nums">
                {fmt(T.perMonth, { price: planPrice(plan.monthlyPrice, plan.currency) })}
                {plan.yearlyPrice !== null
                  ? ` ${fmt(T.perYear, { price: planPrice(plan.yearlyPrice, plan.currency) })}`
                  : ''}
              </span>
            </>
          ) : (
            <span className="text-muted">{T.noPlan}</span>
          )}
        </Row>
        <Row label={T.state}>{subscriptionStateLabel(state)}</Row>
        <Row label={T.clinicians}>
          <span className="tabular-nums">
            {clinicians.limit === null
              ? fmt(T.cliniciansUnlimited, { active: String(clinicians.active) })
              : fmt(T.cliniciansOf, {
                  active: String(clinicians.active),
                  limit: String(clinicians.limit),
                })}
          </span>
        </Row>
        <Row label={T.sms}>
          <span className="block tabular-nums">
            {fmt(T.smsBalance, { count: String(data.smsBalance) })}
          </span>
          {plan ? (
            <span className="block text-muted tabular-nums">
              {fmt(T.smsIncluded, { count: String(plan.smsPerMonth) })}
            </span>
          ) : null}
        </Row>
        {plan ? (
          <Row label={T.modules}>
            {plan.modules.length > 0
              ? plan.modules.map((id: ModuleId) => moduleLabel(id)).join(', ')
              : T.modulesNone}
          </Row>
        ) : null}
        <Row label={T.billing}>{contact || <span className="text-muted">{T.billingNone}</span>}</Row>
      </dl>
      {subscriptionNeedsAttention(state) ? (
        <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
          {T.attention}
        </Alert>
      ) : null}
      {over ? (
        <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
          {T.cliniciansOver}
        </Alert>
      ) : null}
      <ChangeOffer />
    </Card>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-base text-ink">{children}</dd>
    </div>
  )
}

/** Operator support contact (`SUPPORT_*`) for changing the offer. */
function ChangeOffer() {
  const T = S.settings.subscription
  const support = readSupportContact()
  const lines = [
    support.phone ? [T.phone, support.phone] : null,
    support.whatsapp ? [T.whatsapp, support.whatsapp] : null,
    support.email ? [T.email, support.email] : null,
    support.hours ? [T.hours, support.hours] : null,
  ].filter((line): line is [string, string] => line !== null)
  return (
    <section aria-labelledby="subscription-change" className="flex flex-col gap-2">
      <h3 id="subscription-change" className="text-base font-semibold text-ink">
        {T.changeTitle}
      </h3>
      {lines.length > 0 ? (
        <>
          <p className="text-base text-ink">{T.changeBody}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-base">
            {lines.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p className="text-base text-muted">{T.changeNone}</p>
      )}
    </section>
  )
}
