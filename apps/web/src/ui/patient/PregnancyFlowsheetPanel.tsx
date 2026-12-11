import { TableProperties } from 'lucide-react'
import { SectionHeading } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Pregnancy } from '@kenelafia/domain/entities'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { FlowsheetTable } from './FlowsheetTable'
import { usePregnancyFlowsheet } from './usePregnancyFlowsheet'

const HEADING = { title: S.pregnancy.flowsheetPreviousVisits, icon: <TableProperties size={16} /> }

/**
 * Prior visits for a `longitudinal` group inside the visit form (table only — charts would push
 * entry fields below the fold). Empty → null; a real load failure must surface.
 */
export function PregnancyFlowsheetPanel({
  rt,
  session,
  pregnancy,
}: {
  rt: AppRuntime
  session: Session
  pregnancy: Pregnancy
}) {
  const { data: flowsheet, loadError, reload } = usePregnancyFlowsheet(rt, session, pregnancy)
  if (loadError) {
    return (
      <LoadErrorCard
        title={<SectionHeading {...HEADING} level="h3" className="mb-4" />}
        message={loadError}
        onRetry={() => void reload()}
      />
    )
  }
  if (!flowsheet || flowsheet.rows.length === 0) return null

  return (
    <section className="flex flex-col gap-4 py-2">
      <SectionHeading {...HEADING} level="h3" />
      <FlowsheetTable flowsheet={flowsheet} />
    </section>
  )
}
