import { S, fmt } from '@/i18n'
import { formatRecordedDate, formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { gestationalWeeksLabel } from '@/clinical/measureText'
import type { CarnetData } from './carnet'
import { printAndAudit } from './printAudit'
import { PrintToolbar } from './PrintToolbar'

export function PrintCarnet({ data, onClose }: { data: CarnetData; onClose: () => void }) {
  const cols = data.flowsheet.columns
  return (
    <div className="printable fixed inset-0 z-[60] overflow-auto bg-[#ffffff] p-6 text-[#191d1a] sm:p-10">
      <PrintToolbar
        onPrint={() => printAndAudit('booklet', { patientId: data.patientId })}
        onClose={onClose}
      />

      <article className="mx-auto max-w-3xl">
        <header className="mb-6 border-b border-[#d3d6cf] pb-4">
          <p className="text-xs font-semibold text-[#191d1a]">{data.siteName}</p>
          <h1 className="mt-1 text-xl font-semibold">{data.title}</h1>
          <p className="mt-1 text-xs text-[#5c635e]">
            {fmt(S.carnet.printGeneratedOn, { date: formatRecordedDate(data.generatedAt) })}
          </p>
        </header>

        <div className="grid gap-6 sm:grid-cols-2">
          <CarnetBlock title={S.carnet.sectionIdentity} fields={data.identity} />
          <CarnetBlock title={S.pregnancy.ongoing} fields={data.pregnancy} />
        </div>

        <section className="mt-7">
          <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{S.carnet.sectionFlowsheet}</h2>
          {data.flowsheet.rows.length === 0 ? (
            <p className="text-sm text-[#5c635e]">{S.carnet.flowsheetEmpty}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                      {S.carnet.colMeasure}
                    </th>
                    {cols.map((c) => (
                      <th
                        key={c.encounterId}
                        className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-center font-medium"
                      >
                        <div>{formatRecordedDay(c.date)}</div>
                        {c.gaDays != null ? (
                          <div className="text-xs font-normal text-[#5c635e]">
                            {gestationalWeeksLabel(c.gaDays)}
                          </div>
                        ) : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.flowsheet.rows.map((row) => (
                    <tr key={row.conceptCode}>
                      <th className="border border-[#d3d6cf] p-1 text-left font-normal">
                        {row.label}
                        {row.unit ? <span className="text-[#5c635e]"> ({row.unit})</span> : null}
                      </th>
                      {row.cells.map((cell, i) => (
                        <td key={i} className="border border-[#d3d6cf] p-1 text-center">
                          {cell?.display ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <footer className="mt-8 border-t border-[#d3d6cf] pt-3 text-xs text-[#868d88]">
          {S.carnet.printFooter}
        </footer>
      </article>
    </div>
  )
}

function CarnetBlock({ title, fields }: { title: string; fields: { label: string; value: string }[] }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{title}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {fields.map((f) => (
          <div key={f.label} className="contents">
            <dt className="text-[#5c635e]">{f.label}</dt>
            <dd className="font-medium">{f.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
