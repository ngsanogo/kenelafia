import { PrintDocument } from './PrintDocument'
import { Barcode } from './Barcode'
import { S } from '@/i18n'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'
import { birthDateLabel, formatPatientName, genderLabel } from '@/ui/patient/patientLabels'
import { IDENTIFIER_LABEL } from '@/ui/patient/patientIdentifierInput'
import { identifierKey } from '@/core/identifier'

/**
 * Printable patient identity card. Reuses the A4 PrintDocument shell (facility letterhead
 * + browser "Save as PDF", offline, no dependency). The record number is rendered as a scannable
 * Code 39 barcode for fast reception lookup; structured identifiers (NINA, CNI, insurer…) are shown
 * human-readable. The NINA check letter is treated as opaque (its algorithm is unpublished — §7,
 * `@/core/identifier`), so nothing here validates or fabricates it.
 */
export function PrintPatientCard({
  patient,
  site,
  onClose,
}: {
  patient: Patient
  site: SiteSingleton
  onClose: () => void
}) {
  return (
    <PrintDocument
      site={site}
      title={S.patient.cardTitle}
      onClose={onClose}
      patient={{ patientId: patient.id }}
    >
      <div className="flex justify-center">
        <div className="flex w-full max-w-[460px] flex-col items-center gap-5 rounded-lg border border-[#d3d6cf] px-6 py-6">
          <dl className="grid w-full grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-[#5c635e]">{S.patient.family}</dt>
            <dd className="font-medium text-[#191d1a]">{formatPatientName(patient)}</dd>
            <dt className="text-[#5c635e]">{S.patient.readableId}</dt>
            <dd className="font-mono font-medium text-[#191d1a]">{patient.readableId}</dd>
            <dt className="text-[#5c635e]">{S.patient.gender}</dt>
            <dd className="font-medium text-[#191d1a]">{genderLabel(patient.gender)}</dd>
            <dt className="text-[#5c635e]">{S.patient.birthDate}</dt>
            <dd className="font-medium text-[#191d1a]">{birthDateLabel(patient)}</dd>
            {(patient.identifiers ?? []).map((id) => (
              <div key={identifierKey(id)} className="contents">
                <dt className="text-[#5c635e]">{IDENTIFIER_LABEL[id.system]}</dt>
                <dd className="font-mono font-medium text-[#191d1a]">{id.value}</dd>
              </div>
            ))}
          </dl>

          <div className="flex flex-col items-center gap-1">
            <Barcode value={patient.readableId} height={54} module={2} />
            <span className="font-mono text-xs tracking-[0.3em] text-[#5c635e]">
              {patient.readableId}
            </span>
          </div>
        </div>
      </div>
    </PrintDocument>
  )
}
