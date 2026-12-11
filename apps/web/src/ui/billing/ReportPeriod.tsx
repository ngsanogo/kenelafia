import { S } from '@/i18n'
import { FIELD_DATE_CLASS, FIELD_LABEL_CLASS } from '@/ui/common/primitives'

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
      <label className="flex flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>{S.billing.financialFrom}</span>
        <input
          type="date"
          value={start}
          onChange={(e) => onStart(e.target.value)}
          className={FIELD_DATE_CLASS}
        />
      </label>
      <label className="flex flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>{S.billing.financialTo}</span>
        <input
          type="date"
          value={end}
          onChange={(e) => onEnd(e.target.value)}
          className={FIELD_DATE_CLASS}
        />
      </label>
    </>
  )
}
