import { PrintDocument } from './PrintDocument'
import { S, fmt } from '@/i18n'
import type { MedicationLine, Patient, Prescription } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { birthLine, formatPatientName, genderLabel } from '@/ui/patient/patientLabels'
import { formatMedicationLabel } from '@kenelafia/domain/prescription'

/**
 * Printable prescription via A4 `PrintDocument`.
 *
 * ⛔ §7: prints only what the prescriber ENTERED. No dose/interaction content is added by the app.
 *
 * `integrityVerified` from the caller's seal check: a failed seal prints a red alert so a paper
 * ordonnance cannot look authentic while lines no longer match what was sealed.
 */
export function PrintPrescription({
  prescription,
  patient,
  prescriberName,
  integrityVerified,
  site,
  onClose,
}: {
  prescription: Prescription
  patient: Patient
  prescriberName: string
  integrityVerified: boolean
  site: SiteSingleton
  onClose: () => void
}) {
  const T = S.prescription
  return (
    <PrintDocument
      site={site}
      title={T.printTitle}
      onClose={onClose}
      generatedAt={prescription.prescribedAt}
      patient={{ patientId: patient.id }}
      footer={
        <>
          {integrityVerified ? null : (
            <p role="alert" className="mb-1 font-semibold text-[#b42318]">
              {S.documents.integrityFailed}
            </p>
          )}
          <div className="mt-4 flex items-end justify-between gap-4">
            <div className="text-[#5c635e]">
              {S.documents.practitioner} : <span className="text-[#191d1a]">{prescriberName}</span>
            </div>
            <div className="w-56 border-t border-[#d3d6cf] pt-1 text-center text-[#5c635e]">
              {S.documents.signature}
            </div>
          </div>
        </>
      }
    >
      <dl className="mb-6 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-[#5c635e]">{T.patientLabel}</dt>
        <dd className="font-medium">{formatPatientName(patient)}</dd>
        <dt className="text-[#5c635e]">{S.patient.gender}</dt>
        <dd className="font-medium">{genderLabel(patient.gender)}</dd>
        <dt className="text-[#5c635e]">{S.patient.birthDate}</dt>
        <dd className="font-medium">{birthLine(patient, new Date(prescription.prescribedAt))}</dd>
        <dt className="text-[#5c635e]">{T.fileLabel}</dt>
        <dd className="font-medium">{patient.readableId}</dd>
      </dl>

      <ol className="flex flex-col gap-4">
        {prescription.lines.map((line, i) => (
          <li key={i} className="border-b border-[#eceee9] pb-3 last:border-b-0">
            <p className="text-base font-semibold">
              {i + 1}. {formatMedicationLabel(line)}
            </p>
            <p className="mt-1 text-sm">{line.dosage}</p>
            <p className="mt-1 text-xs text-[#5c635e]">{metaLine(line)}</p>
            {line.instructions ? (
              <p className="mt-1 text-xs italic text-[#5c635e]">{line.instructions}</p>
            ) : null}
          </li>
        ))}
      </ol>
    </PrintDocument>
  )
}

function metaLine(line: MedicationLine): string {
  const T = S.prescription
  const parts: string[] = []
  if (line.route) parts.push(T.routes[line.route])
  if (line.frequency?.trim()) parts.push(line.frequency.trim())
  if (typeof line.durationDays === 'number' && line.durationDays > 0) {
    parts.push(`${line.durationDays} ${T.durationUnit}`)
  }
  if (typeof line.quantity === 'number' && line.quantity > 0) {
    parts.push(`${T.qtyShort} ${line.quantity}`)
  }
  if (line.asNeeded) {
    parts.push(
      line.asNeededReason
        ? fmt(T.asNeededShortWithReason, { reason: line.asNeededReason })
        : T.asNeededShort,
    )
  }
  return parts.join(' · ')
}
