import { ActivityReportPanel } from '@/ui/settings/ActivityReportPanel'
import { SnisPanel } from '@/ui/settings/SnisPanel'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import { S } from '@/i18n'

/**
 * Screen for the "analytics" module: facility activity and SNIS/DHIS2 indicators.
 * The operational consultation register stays on Home (core tool):
 * aggregated reporting (optional module) is separate from the daily work list (core).
 */
export function AnalyticsScreen({ rt, site }: ModuleScreenProps) {
  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-xl font-semibold text-ink">{S.nav.analytics}</h1>
      <ActivityReportPanel rt={rt} site={site} />
      <SnisPanel rt={rt} site={site} />
    </div>
  )
}
