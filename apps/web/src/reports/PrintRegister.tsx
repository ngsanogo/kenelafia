import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { RegisterData } from './register'
import { printAndAudit } from './printAudit'
import { PrintToolbar } from './PrintToolbar'

/** Print view for the periodic antenatal (CPN) register. */
export function PrintRegister({ data, onClose }: { data: RegisterData; onClose: () => void }) {
  return (
    <div className="printable printable--landscape fixed inset-0 z-[60] overflow-auto bg-[#ffffff] p-6 text-[#191d1a] sm:p-10">
      <PrintToolbar onPrint={() => printAndAudit('register')} onClose={onClose} />
      <header className="mb-6 border-b pb-4">
        <h1 className="text-lg font-semibold">{fmt(S.register.printTitle, { site: data.siteName })}</h1>
        <p className="text-sm text-[#5c635e]">
          {fmt(S.register.printPeriod, {
            from: formatRecordedDate(data.periodStart),
            to: formatRecordedDate(data.periodEnd),
            date: formatRecordedDate(data.generatedAt),
          })}
        </p>
        <p className="mt-1 text-xs text-[#5c635e]">{S.register.printNotice}</p>
      </header>
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="bg-[#f6f6f2]">
            <th className="border p-2 text-left">{S.register.colFile}</th>
            <th className="border p-2 text-left">{S.register.colPatient}</th>
            <th className="border p-2">{S.register.colAge}</th>
            <th className="border p-2">{S.register.colVillage}</th>
            <th className="border p-2">{S.register.colLmp}</th>
            <th className="border p-2">{S.register.colGa}</th>
            <th className="border p-2">{S.register.colGravidaPara}</th>
            <th className="border p-2">{S.register.colVisits}</th>
            <th className="border p-2">{S.register.colHb}</th>
            <th className="border p-2">{S.register.colHiv}</th>
            <th className="border p-2">{S.register.colReferral}</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.readableId}>
              <td className="border p-2 font-mono">{r.readableId}</td>
              <td className="border p-2">{r.name}</td>
              <td className="border p-2 text-center">{r.age}</td>
              <td className="border p-2">{r.village ?? '—'}</td>
              <td className="border p-2">{r.lmp ?? '—'}</td>
              <td className="border p-2">{r.ga ?? '—'}</td>
              <td className="border p-2 text-center">
                {r.gravida ?? '—'}/{r.para ?? '—'}
              </td>
              <td className="border p-2">{r.visits || '—'}</td>
              <td className="border p-2 text-center">{r.hb ?? '—'}</td>
              <td className="border p-2">{r.vih ?? '—'}</td>
              <td className="border p-2 text-center">{r.reference ? S.register.referred : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.rows.length === 0 ? (
        <p className="mt-4 text-sm text-[#5c635e]">{S.register.printEmpty}</p>
      ) : null}
    </div>
  )
}
