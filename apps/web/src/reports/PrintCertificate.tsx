import { PrintDocument } from './PrintDocument'
import { PrintHandSignature } from './PrintHandSignature'
import { S, fmt } from '@/i18n'
import { roleLabel } from '@/auth/roleLabel'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { MedicalCertificate, Patient } from '@kenelafia/domain/entities'
import { birthLine, formatPatientName, genderLabel } from '@/ui/patient/patientLabels'
import { verifyCertificateIntegrity } from '@/clinical/certificateSeal'

export interface CertificatePrintData {
  certificate: MedicalCertificate
  patient: Patient
  integrityVerified: boolean
  /** Of the signatory, or of the author while it is a draft. */
  professionalNumber?: string
}

export async function buildCertificatePrintData(
  certificate: MedicalCertificate,
  patient: Patient,
  professionalNumber?: string,
): Promise<CertificatePrintData> {
  return {
    certificate,
    patient,
    professionalNumber,
    integrityVerified:
      certificate.status === 'issued' ? await verifyCertificateIntegrity(certificate) : false,
  }
}

function templateTitle(cert: MedicalCertificate): string {
  return S.certificates.templates[cert.templateId]
}

function fitnessLabel(conclusion: string): string {
  if (conclusion === 'fit') return S.certificates.fitness.fit
  if (conclusion === 'unfit') return S.certificates.fitness.unfit
  return S.certificates.fitness.fitWithRestrictions
}

function FieldRows({ cert }: { cert: MedicalCertificate }) {
  const f = cert.fields
  const rows: { label: string; value: string }[] = []
  if (f.templateId === 'sick-leave') {
    rows.push({ label: S.certificates.fields.startDate, value: formatRecordedDate(f.startDate) })
    rows.push({ label: S.certificates.fields.endDate, value: formatRecordedDate(f.endDate) })
    if (f.partial) rows.push({ label: S.certificates.fields.partial, value: S.common.yes })
    if (f.reasonNote) rows.push({ label: S.certificates.fields.reasonNote, value: f.reasonNote })
  } else if (f.templateId === 'attendance') {
    rows.push({ label: S.certificates.fields.presenceDate, value: formatRecordedDate(f.presenceDate) })
    if (f.timeFrom) rows.push({ label: S.certificates.fields.timeFrom, value: f.timeFrom })
    if (f.timeTo) rows.push({ label: S.certificates.fields.timeTo, value: f.timeTo })
  } else {
    rows.push({ label: S.certificates.fields.examinedOn, value: formatRecordedDate(f.examinedOn) })
    rows.push({ label: S.certificates.fields.conclusion, value: fitnessLabel(f.conclusion) })
    if (f.restrictionsNote) {
      rows.push({ label: S.certificates.fields.restrictionsNote, value: f.restrictionsNote })
    }
    if (f.validUntil) {
      rows.push({
        label: S.certificates.fields.validUntil,
        value: formatRecordedDate(f.validUntil),
      })
    }
  }
  if (cert.notes) rows.push({ label: S.certificates.fields.notes, value: cert.notes })
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <dt className="text-[#5c635e]">{r.label}</dt>
          <dd className="whitespace-pre-wrap font-medium">{r.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Printable certificate via PrintDocument (browser Save as PDF; no PDF library). */
export function PrintCertificate({
  data,
  site,
  onClose,
}: {
  data: CertificatePrintData
  site: SiteSingleton
  onClose: () => void
}) {
  const { certificate: cert, patient } = data
  const issued = cert.status === 'issued' && cert.signature
  return (
    <PrintDocument
      site={site}
      title={templateTitle(cert)}
      onClose={onClose}
      generatedAt={cert.issuedAt ?? cert.updatedAt}
      patient={{ patientId: patient.id }}
      footer={
        issued ? (
          <div className="mt-4 flex flex-col gap-2">
            <div className="text-xs font-semibold text-[#5c635e]">
              {S.documents.electronicSignature}
              {data.integrityVerified === false ? (
                <span className="ml-2 font-semibold text-[#b42318]">{S.documents.integrityFailed}</span>
              ) : (
                <span className="ml-2 font-normal text-[#5c635e]">
                  ({S.documents.integrityVerified})
                </span>
              )}
            </div>
            <div className="text-sm">
              <span className="text-[#5c635e]">{S.documents.signedBy} : </span>
              <span className="font-medium text-[#191d1a]">{cert.signature!.signatoryName}</span>
              <span className="text-[#5c635e]">
                {' '}
                —{' '}
                {fmt(S.documents.signedAtBy, {
                  date: formatRecordedDate(cert.signature!.signedAt),
                  role: roleLabel(cert.signature!.signatoryRole),
                })}
              </span>
              {data.professionalNumber ? (
                <p className="text-[#5c635e]">
                  {fmt(S.documents.professionalNumber, { number: data.professionalNumber })}
                </p>
              ) : null}
            </div>
          </div>
        ) : (
          <PrintHandSignature name={cert.authorName} number={data.professionalNumber} />
        )
      }
    >
      {cert.readableId ? (
        <p className="mb-4 text-sm font-semibold text-[#191d1a]">
          {fmt(S.certificates.number, { id: cert.readableId })}
        </p>
      ) : null}

      <section className="mb-6">
        <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">
          {patient.gender === 'female' ? S.documents.sectionPatientFemale : S.documents.sectionPatient}
        </h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-[#5c635e]">{S.patient.family}</dt>
          <dd className="font-medium">{formatPatientName(patient)}</dd>
          <dt className="text-[#5c635e]">{S.patient.readableId}</dt>
          <dd className="font-mono font-medium">{patient.readableId}</dd>
          <dt className="text-[#5c635e]">{S.patient.gender}</dt>
          <dd className="font-medium">{genderLabel(patient.gender)}</dd>
          <dt className="text-[#5c635e]">{S.patient.birthDate}</dt>
          <dd className="font-medium">{birthLine(patient)}</dd>
        </dl>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-[#5c635e]">{S.certificates.sectionBody}</h2>
        <FieldRows cert={cert} />
      </section>
    </PrintDocument>
  )
}
