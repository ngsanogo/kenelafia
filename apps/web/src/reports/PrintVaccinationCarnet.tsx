import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { VaccinationCarnetData } from './vaccinationCarnet'
import { printAndAudit } from './printAudit'
import { PrintToolbar } from './PrintToolbar'

/** Print view of the EPI vaccination booklet — same overlay pattern as {@link PrintCarnet}. */
export function PrintVaccinationCarnet({
  data,
  onClose,
}: {
  data: VaccinationCarnetData
  onClose: () => void
}) {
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

        <section className="mb-7">
          <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{S.carnet.sectionIdentity}</h2>
          <dl className="grid gap-2 sm:grid-cols-2">
            {data.identity.map((f) => (
              <div
                key={f.label}
                className="flex justify-between gap-3 border-b border-[#eee] py-1 text-sm"
              >
                <dt className="text-[#5c635e]">{f.label}</dt>
                <dd className="font-medium">{f.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-sm text-[#5c635e]">{data.coverageLabel}</p>
        </section>

        <section className="mb-7">
          <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">
            {S.immunization.carnetGivenTitle}
          </h2>
          {data.doses.length === 0 ? (
            <p className="text-sm text-[#5c635e]">{S.immunization.empty}</p>
          ) : (
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr>
                  <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                    {S.immunization.vaccineLabel}
                  </th>
                  <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-center font-medium">
                    {S.immunization.doseNumberLabel}
                  </th>
                  <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                    {S.immunization.carnetDateCol}
                  </th>
                  <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                    {S.immunization.lotLabel}
                  </th>
                  <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                    {S.immunization.carnetStatusCol}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.doses.map((row, i) => (
                  <tr key={`${row.label}-${row.doseNumber}-${i}`}>
                    <td className="border border-[#d3d6cf] p-1">{row.label}</td>
                    <td className="border border-[#d3d6cf] p-1 text-center">{row.doseNumber}</td>
                    <td className="border border-[#d3d6cf] p-1">{row.administeredOn}</td>
                    <td className="border border-[#d3d6cf] p-1">{row.lot}</td>
                    <td className="border border-[#d3d6cf] p-1">{row.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section>
          <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{S.immunization.dueTitle}</h2>
          {data.due.length === 0 ? (
            <p className="text-sm text-[#5c635e]">{S.immunization.dueNone}</p>
          ) : (
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr>
                  <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                    {S.immunization.vaccineLabel}
                  </th>
                  <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-center font-medium">
                    {S.immunization.doseNumberLabel}
                  </th>
                  <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                    {S.immunization.carnetDueCol}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.due.map((row) => (
                  <tr key={`${row.label}-${row.doseNumber}`}>
                    <td className="border border-[#d3d6cf] p-1">{row.label}</td>
                    <td className="border border-[#d3d6cf] p-1 text-center">{row.doseNumber}</td>
                    <td className="border border-[#d3d6cf] p-1">
                      {row.dueOn}
                      {row.overdue ? (
                        <span className="ml-2 text-xs font-semibold text-alert">
                          {S.immunization.overdueBadge}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <p className="mt-8 text-xs text-[#5c635e]">{S.immunization.carnetFooter}</p>
      </article>
    </div>
  )
}
