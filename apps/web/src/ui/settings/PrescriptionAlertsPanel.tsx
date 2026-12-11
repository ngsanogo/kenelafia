import { useCallback, useMemo } from 'react'
import { AlertTriangle, ShieldCheck } from 'lucide-react'
import type { TelemetrySafetyRule, TelemetrySafetyRuleSummary } from '@kenelafia/api-contract'
import { Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { fetchPrescriptionAlertRates } from '@/sync/telemetryPush'
import { useLoadable } from '../common/useLoadable'
import { ListSkeleton } from '@/ui/common/ListSkeleton'

/** Share of a rule's blocks that were overridden, in whole percent; null when it never blocked. */
function overridePercent(r: TelemetrySafetyRuleSummary): number | null {
  return r.blocked > 0 ? Math.round((r.overridden / r.blocked) * 100) : null
}

/**
 * The most overridden rules first: they are the ones to review. A rule that only warned comes after
 * every rule that blocked, by its number of warnings.
 */
export function rankAlertRules(
  rows: readonly TelemetrySafetyRuleSummary[],
): TelemetrySafetyRuleSummary[] {
  return [...rows].sort(
    (a, b) =>
      (overridePercent(b) ?? -1) - (overridePercent(a) ?? -1) ||
      b.overridden - a.overridden ||
      b.blocked - a.blocked ||
      b.warned - a.warned ||
      a.rule.localeCompare(b.rule),
  )
}

/**
 * "Prescription alerts by rule": how often each safety rule blocked, was overridden, or warned,
 * over 30 days and every workstation of the facility. Counters only, by rule: nothing names a
 * patient or a prescriber. No threshold colours a rate: whether a rate is too high is a clinician's
 * reading, not the screen's.
 */
export function PrescriptionAlertsPanel({ siteId }: { siteId: string }) {
  const T = S.clinicalContent.alerts
  const labels: Record<TelemetrySafetyRule, string> = T.rules
  const load = useCallback(() => fetchPrescriptionAlertRates({ siteId }), [siteId])
  const read = useLoadable(load, { fallbackMessage: T.loadError })
  const rows = useMemo(() => (read.data ? rankAlertRules(read.data) : null), [read.data])

  return (
    <Card title={T.title} description={T.hint}>
      <div className="flex flex-col gap-3">
        {read.loadError ? (
          <p role="alert" className="flex items-start gap-1 text-sm text-alert">
            <span className="flex h-5 shrink-0 items-center">
              <AlertTriangle size={16} aria-hidden />
            </span>
            {read.loadError}
          </p>
        ) : rows === null ? (
          <ListSkeleton rows={3} />
        ) : rows.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-ink">
            <ShieldCheck size={16} className="shrink-0" aria-hidden />
            {T.empty}
          </p>
        ) : (
          <Table caption={T.title} captionHidden>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  {T.columnRule}
                </th>
                <th scope="col" className={`${TH_CLASS} text-right`}>
                  {T.columnBlocked}
                </th>
                <th scope="col" className={`${TH_CLASS} text-right`}>
                  {T.columnOverridden}
                </th>
                <th scope="col" className={`${TH_CLASS} text-right`}>
                  {T.columnRate}
                </th>
                <th scope="col" className={`${TH_CLASS} text-right`}>
                  {T.columnWarned}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const percent = overridePercent(r)
                return (
                  <tr key={r.rule} className={TR_CLASS}>
                    <th scope="row" className={`${TD_CLASS} text-left font-normal text-ink`}>
                      {labels[r.rule]}
                    </th>
                    <td className={`${TD_CLASS} text-right text-ink tabular-nums`}>{r.blocked}</td>
                    <td className={`${TD_CLASS} text-right text-ink tabular-nums`}>{r.overridden}</td>
                    <td className={`${TD_CLASS} text-right font-medium text-ink tabular-nums`}>
                      {percent === null ? T.noRate : fmt(T.rate, { percent })}
                    </td>
                    <td className={`${TD_CLASS} text-right text-muted tabular-nums`}>{r.warned}</td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
        )}
        <p className="text-sm text-muted">{T.olderWorkstations}</p>
      </div>
    </Card>
  )
}
