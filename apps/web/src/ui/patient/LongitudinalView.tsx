import { LineChart, TableProperties } from 'lucide-react'
import { Card, SectionHeading } from '@/ui/common/primitives'
import { TrendChart, type TrendPoint } from '../charts/TrendChart'
import { BloodPressureTrendChart, alignBloodPressurePoints } from '../charts/BloodPressureTrendChart'
import { referenceBandFor } from '@/clinical/referenceBands'
import { minAxisSpanFor } from '@/ui/charts/axis'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Pregnancy } from '@kenelafia/domain/entities'
import type { Flowsheet, FlowsheetRow } from '@/clinical/flowsheet'
import { gestationalWeeksLabel } from '@/clinical/measureText'
import { BP_DIASTOLIC_CODE, BP_SYSTOLIC_CODE } from '@/clinical/vitalsSeries'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { FlowsheetTable } from './FlowsheetTable'
import { usePregnancyFlowsheet } from './usePregnancyFlowsheet'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'

const FLOWSHEET_HEADING = { title: S.pregnancy.flowsheetTitle, icon: <TableProperties size={16} /> }

/** Longitudinal follow-up: flowsheet (visits × concepts) + traceable measurement charts. */
/** This view is one pregnancy's: its reference zones are the antenatal ones. */
const IN_PREGNANCY = { pregnant: true } as const

export function LongitudinalView({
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
        title={<SectionHeading {...FLOWSHEET_HEADING} className="mb-4" />}
        message={loadError}
        onRetry={() => void reload()}
      />
    )
  }
  if (!flowsheet || flowsheet.rows.length === 0) return null

  const shortX = flowsheet.columns.map((c) =>
    c.gaDays != null ? gestationalWeeksLabel(c.gaDays) : formatRecordedDay(c.date),
  )
  const graphable = flowsheet.rows.filter(
    (r) => r.graphable && r.cells.filter((c) => c?.numeric != null).length >= 2,
  )
  const sysRow = graphable.find((r) => r.conceptCode === BP_SYSTOLIC_CODE)
  const diaRow = graphable.find((r) => r.conceptCode === BP_DIASTOLIC_CODE)
  const bpMerged =
    sysRow && diaRow
      ? alignBloodPressurePoints(
          rowToTrendPoints(sysRow, flowsheet, shortX),
          rowToTrendPoints(diaRow, flowsheet, shortX),
        )
      : []
  const graphableSingles = graphable.filter(
    (r) => r.conceptCode !== BP_SYSTOLIC_CODE && r.conceptCode !== BP_DIASTOLIC_CODE,
  )

  return (
    <>
      <Card {...FLOWSHEET_HEADING}>
        <FlowsheetTable flowsheet={flowsheet} />
      </Card>

      {graphable.length > 0 ? (
        <Card title={S.pregnancy.chartsTitle} icon={<LineChart size={16} />}>
          {/* Three across on a desktop, as in the vital-signs trends: the charts' 12-unit labels
              then render at about 12 px. */}
          <div className="grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {bpMerged.length >= 2 ? (
              <BloodPressureTrendChart
                title={S.pregnancy.chartBloodPressure}
                unit="mmHg"
                points={bpMerged}
                systolicBand={referenceBandFor(BP_SYSTOLIC_CODE, IN_PREGNANCY)}
                diastolicBand={referenceBandFor(BP_DIASTOLIC_CODE, IN_PREGNANCY)}
              />
            ) : null}
            {graphableSingles.map((row) => {
              const pts = rowToTrendPoints(row, flowsheet, shortX)
              return (
                <TrendChart
                  key={row.conceptCode}
                  title={row.label}
                  unit={row.unit}
                  points={pts}
                  band={referenceBandFor(row.conceptCode, IN_PREGNANCY)}
                  minSpan={minAxisSpanFor(
                    row.conceptCode,
                    pts.map((p) => p.value),
                  )}
                />
              )
            })}
          </div>
        </Card>
      ) : null}
    </>
  )
}

function rowToTrendPoints(row: FlowsheetRow, flowsheet: Flowsheet, shortX: string[]): TrendPoint[] {
  return row.cells
    .map((c, i): TrendPoint | null => {
      if (c?.numeric == null) return null
      const col = flowsheet.columns[i]
      const x = col?.gaDays ?? (col ? Math.round(Date.parse(col.date) / 86_400_000) : undefined)
      return { label: shortX[i], value: c.numeric, x }
    })
    .filter((p): p is TrendPoint => p != null)
}
