import { S } from '@/i18n'
import type { Flowsheet } from '@/clinical/flowsheet'
import { gestationalWeeksLabel } from '@/clinical/measureText'
import { Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'

/**
 * Shared N-visits flowsheet (record + visit form) so the two UIs cannot drift. Sticky first column
 * keeps row labels visible across many visits on a tablet.
 */
export function FlowsheetTable({ flowsheet }: { flowsheet: Flowsheet }) {
  return (
    <Table caption={S.pregnancy.flowsheetTitle} captionHidden>
      <thead>
        <tr>
          <th className={`${TH_CLASS} sticky left-0 z-10 bg-page`}>{S.pregnancy.flowsheetColMeasure}</th>
          {flowsheet.columns.map((c) => (
            <th key={c.encounterId} className={`${TH_CLASS} whitespace-nowrap text-right tabular-nums`}>
              <span className="block text-ink">{formatRecordedDay(c.date)}</span>
              {c.gaDays != null ? (
                <span className="block">{gestationalWeeksLabel(c.gaDays)}</span>
              ) : null}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {flowsheet.rows.map((row) => (
          <tr key={row.conceptCode} className={TR_CLASS}>
            <th
              scope="row"
              className={`${TD_CLASS} sticky left-0 z-10 bg-page text-left font-normal text-ink`}
            >
              {row.label}
              {row.unit ? <span className="text-muted"> ({row.unit})</span> : null}
            </th>
            {row.cells.map((cell, i) => (
              <td key={i} className={`${TD_CLASS} text-right tabular-nums text-ink`}>
                {cell?.display ?? <span className="text-muted">·</span>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </Table>
  )
}
