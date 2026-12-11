import { PrintDocument } from './PrintDocument'
import type { ConsultationReportData, ReportField, ReportLetter } from './consultationReport'
import { S, fmt } from '@/i18n'
import type { SiteSingleton } from '@kenelafia/domain/identity'

/** Electronic seal lines when signed; handwritten signature line for unsigned preview. */
/** A letter's text is the clinician's reason or reply, not a visit's conclusion. */
function narrativeHeading(letter: ReportLetter | undefined): string {
  if (!letter) return S.documents.sectionNarrative
  return letter.purpose === 'referral'
    ? S.reports.letters.narrativeLabelReferral
    : S.reports.letters.narrativeLabelCounterReferral
}

function SignatureFooter({ data }: { data: ConsultationReportData }) {
  if (data.signatures && data.signatures.length > 0) {
    return (
      <div className="mt-4 flex flex-col gap-2">
        <div className="text-xs font-semibold text-[#5c635e]">
          {S.documents.electronicSignature}
          {data.integrityVerified === false ? (
            <span className="ml-2 font-semibold text-[#b42318]">{S.documents.integrityFailed}</span>
          ) : (
            <span className="ml-2 font-normal text-[#5c635e]">({S.documents.integrityVerified})</span>
          )}
        </div>
        {data.signatures.map((sig) => (
          <div key={sig.label} className="text-sm">
            <span className="text-[#5c635e]">{sig.label} : </span>
            <span className="font-medium text-[#191d1a]">{sig.name}</span>
            <span className="text-[#5c635e]"> — {sig.detail}</span>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="mt-4 flex items-end justify-between gap-4">
      <div className="text-[#5c635e]">
        {S.documents.practitioner} : <span className="text-[#191d1a]">{data.practitionerName}</span>
      </div>
      <div className="w-56 border-t border-[#d3d6cf] pt-1 text-center text-[#5c635e]">
        {S.documents.signature}
      </div>
    </div>
  )
}

export function PrintConsultationReport({
  data,
  site,
  onClose,
}: {
  data: ConsultationReportData
  site: SiteSingleton
  onClose: () => void
}) {
  return (
    <PrintDocument
      site={site}
      title={data.title}
      onClose={onClose}
      generatedAt={data.generatedAt}
      patient={data.patientId ? { patientId: data.patientId } : undefined}
      footer={<SignatureFooter data={data} />}
    >
      {data.letter ? (
        <p className="mb-6 text-sm font-medium text-[#191d1a]">
          {fmt(S.reports.letters.recipientLine, { recipient: data.letter.recipient })}
        </p>
      ) : null}

      <div className="grid gap-6 sm:grid-cols-2">
        <Block title={data.patientHeading ?? S.documents.sectionPatient} fields={data.identity} />
        <Block title={S.documents.sectionEncounter} fields={data.encounter} />
      </div>

      {data.narrative && data.narrative.trim().length > 0 ? (
        <section className="mt-7">
          <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{narrativeHeading(data.letter)}</h2>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#191d1a]">{data.narrative}</p>
        </section>
      ) : null}

      {data.letter ? <LetterLists letter={data.letter} /> : null}

      <section className="mt-7">
        <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{S.documents.sectionObservations}</h2>
        {data.observations.length === 0 ? (
          <p className="text-sm text-[#5c635e]">{S.documents.noObservations}</p>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                  {S.documents.colMeasure}
                </th>
                <th className="border border-[#d3d6cf] bg-[#f6f6f2] p-1 text-left font-medium">
                  {S.documents.colValue}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.observations.map((o) => (
                <tr key={o.label}>
                  <th className="border border-[#d3d6cf] p-1 text-left font-normal">
                    {o.label}
                    {o.unit ? <span className="text-[#5c635e]"> ({o.unit})</span> : null}
                  </th>
                  <td className="whitespace-pre-wrap border border-[#d3d6cf] p-1">{o.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </PrintDocument>
  )
}

/** What the receiving clinician must know first, as the chart held it when the letter was signed. */
function LetterLists({ letter }: { letter: ReportLetter }) {
  const L = S.reports.letters
  const lists: [string, string[]][] = [
    [L.allergies, letter.allergies],
    [L.treatments, letter.treatments],
    [L.problems, letter.problems],
  ]
  return (
    <>
      {lists.map(([title, items]) => (
        <section key={title} className="mt-7">
          <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{title}</h2>
          {items.length === 0 ? (
            <p className="text-sm text-[#5c635e]">{L.noneRecorded}</p>
          ) : (
            <ul className="list-disc pl-5 text-sm text-[#191d1a]">
              {items.map((item) => (
                <li key={item} className="whitespace-pre-wrap">
                  {item}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </>
  )
}

function Block({ title, fields }: { title: string; fields: ReportField[] }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{title}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {fields.map((f) => (
          <div key={f.label} className="contents">
            <dt className="text-[#5c635e]">{f.label}</dt>
            <dd className="whitespace-pre-wrap font-medium">{f.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
