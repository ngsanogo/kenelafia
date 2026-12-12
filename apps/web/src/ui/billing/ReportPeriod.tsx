import { S } from '@/i18n'
import { DateField } from '@/ui/common/primitives'

/** The "from … to …" days a billing report covers (financial report, coverage bordereaux). */
export function ReportPeriod({
  start,
  end,
  onStart,
  onEnd,
}: {
  start: string
  end: string
  onStart: (day: string) => void
  onEnd: (day: string) => void
}) {
  return (
    <>
      <DateField label={S.billing.financialFrom} value={start} onChange={onStart} />
      <DateField label={S.billing.financialTo} value={end} onChange={onEnd} />
    </>
  )
}
