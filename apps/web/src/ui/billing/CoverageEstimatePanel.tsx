import { Info } from 'lucide-react'
import { S } from '@/i18n'
import type { PatientCoverage } from '@kenelafia/domain/entities'
import { type CoverageEstimate } from '@kenelafia/domain/billing'
import { coverageShortLabel } from '@/ui/patient/coverageLabels'
import { useMoney } from '@/ui/common/money'

/**
 * Coverage estimate — a non-binding display. The warning banner is always visible: cash-desk aid
 * only, never a binding amount. The desk's real payments are the source of truth for settlement.
 */
export function CoverageEstimatePanel({
  estimate,
  coverage,
}: {
  estimate: CoverageEstimate
  coverage?: PatientCoverage
}) {
  const money = useMoney()
  const isSelfPay = !coverage || coverage.type === 'self-pay'

  // A status note, so a well: the estimate is an aid, never the amount the till records.
  return (
    <section className="flex max-w-2xl flex-col gap-2 rounded-md bg-warn-soft px-4 py-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <Info size={16} className="shrink-0 text-warn" aria-hidden />
        {S.billing.coverageEstimate}
      </h3>

      {isSelfPay ? (
        <p className="text-sm text-ink">{S.billing.noCoverage}</p>
      ) : (
        <>
          <p className="text-sm font-medium text-ink">{coverageShortLabel(coverage)}</p>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
            <div>
              <dt className="text-muted">{S.billing.estCovered}</dt>
              <dd className="font-semibold tabular-nums text-ink">
                {money(estimate.coveredEstimateXof)}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{S.billing.estPatientShare}</dt>
              <dd className="font-semibold tabular-nums text-ink">
                {money(estimate.patientShareEstimateXof)}
              </dd>
            </div>
          </dl>
          <ul className="flex flex-col gap-1 text-sm text-muted">
            {estimate.rateUnknown ? <li>{S.billing.estRateUnknown}</li> : null}
            {estimate.ceilingApplied ? <li>{S.billing.estCeilingApplied}</li> : null}
            {estimate.directBilling ? <li>{S.billing.estDirectBilling}</li> : null}
          </ul>
        </>
      )}

      <p className="text-sm text-muted">{S.billing.coverageDisclaimer}</p>
    </section>
  )
}
