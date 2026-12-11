import { CircleCheck, CircleDot } from 'lucide-react'
import type { Delivery } from '@kenelafia/domain/entities'
import { S } from '@/i18n'
import { useMinuteTick } from '@/ui/common/useMinuteTick'
import { StatusMark } from '@/ui/patient/registerParts'
import { formatLaborDuration } from './deliveryLabels'

/**
 * Where a delivery stands, as an icon and words: in labour, with its running time beside it (the
 * board and the chart read the same clock), or delivered.
 */
export function DeliveryStatus({ delivery: d }: { delivery: Delivery }) {
  const nowAt = useMinuteTick()
  if (d.status === 'in-labor') {
    const elapsed = formatLaborDuration(d.laborOnsetAt, nowAt)
    return (
      <span className="flex flex-col">
        <span className="whitespace-nowrap">
          <StatusMark icon={CircleDot}>{S.delivery.inLabor}</StatusMark>
        </span>
        {elapsed ? (
          <span className="whitespace-nowrap pl-5 tabular-nums text-muted">{elapsed}</span>
        ) : null}
      </span>
    )
  }
  return (
    <StatusMark icon={CircleCheck} tone="muted">
      {S.delivery.completed}
    </StatusMark>
  )
}
