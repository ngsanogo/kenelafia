import { Card } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { SiteSingleton } from '@kenelafia/domain/identity'

/** The facility as it was enrolled: read-only here. */
export function SiteIdentityPanel({ site }: { site: SiteSingleton }) {
  return (
    <Card title={S.settings.siteTitle}>
      <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">{S.enrollment.siteName}</dt>
          <dd className="mt-1 break-words text-base text-ink">{site.name}</dd>
        </div>
        <div>
          <dt className="text-muted">{S.enrollment.codePrefix}</dt>
          <dd className="mt-1 font-mono text-base text-ink">{site.codePrefix}</dd>
        </div>
        <div>
          <dt className="text-muted">{S.enrollment.cpnSchedule}</dt>
          <dd className="mt-1 text-base text-ink">
            {site.cpnSchedule === 'WHO8' ? S.enrollment.scheduleWho8 : S.enrollment.scheduleFanc4}
          </dd>
        </div>
        <div>
          <dt className="text-muted">{S.enrollment.termDays}</dt>
          <dd className="mt-1 text-base text-ink">
            {site.termDays === 287 ? S.enrollment.term287 : S.enrollment.term280}
          </dd>
        </div>
      </dl>
      <p className="mt-4 text-sm text-muted">
        <span className="font-medium text-ink">{S.settings.productTitle}.</span> {S.settings.productBody}
      </p>
    </Card>
  )
}
