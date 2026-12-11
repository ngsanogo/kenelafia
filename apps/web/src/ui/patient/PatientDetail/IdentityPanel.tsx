import { identifierKey } from '@/core/identifier'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { genderLabel, maritalLabel, patientAgeLine, rhesusLabel } from '../patientLabels'
import { describeCoverage } from '../coverageLabels'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { IDENTIFIER_LABEL } from '../patientIdentifierInput'

export function IdentityPanel({ patient }: { patient: Patient }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
      <Info label={S.patient.gender} value={genderLabel(patient.gender)} />
      <Info label={S.patient.age} value={patientAgeLine(patient)} />
      <Info label={S.patient.birthDate} value={birthDateLabel(patient)} />
      {patient.deceasedBoolean && patient.deceasedDateTime ? (
        <Info label={S.patient.deceasedDate} value={formatRecordedDate(patient.deceasedDateTime)} />
      ) : null}
      {patient.village ? <Info label={S.patient.village} value={patient.village} /> : null}
      {patient.commune ? <Info label={S.patient.commune} value={patient.commune} /> : null}
      {patient.city ? <Info label={S.patient.city} value={patient.city} /> : null}
      {patient.region ? <Info label={S.patient.region} value={patient.region} /> : null}
      {patient.address ? <Info label={S.patient.address} value={patient.address} /> : null}
      {patient.phone ? <Info label={S.patient.phone} value={patient.phone} /> : null}
      {patient.email ? <Info label={S.patient.email} value={patient.email} /> : null}
      {(patient.identifiers ?? []).map((id) => (
        <Info key={identifierKey(id)} label={IDENTIFIER_LABEL[id.system]} value={id.value} />
      ))}
      {patient.nationality ? <Info label={S.patient.nationality} value={patient.nationality} /> : null}
      {/* `'unknown'` is the clearable sentinel these fields store, not a value worth a row. */}
      {patient.maritalStatus && patient.maritalStatus !== 'unknown' ? (
        <Info label={S.patient.maritalStatus} value={maritalLabel(patient.maritalStatus)} />
      ) : null}
      {patient.occupation ? <Info label={S.patient.occupation} value={patient.occupation} /> : null}
      {patient.bloodGroup && patient.bloodGroup !== 'unknown' ? (
        <Info label={S.patient.bloodGroup} value={patient.bloodGroup} />
      ) : null}
      {patient.rhesus && patient.rhesus !== 'unknown' ? (
        <Info label={S.patient.rhesus} value={rhesusLabel(patient.rhesus)} />
      ) : null}
      {patient.emergencyContactName ? (
        <Info
          label={S.patient.emergencyContact}
          value={`${patient.emergencyContactName}${patient.emergencyContactPhone ? ` · ${patient.emergencyContactPhone}` : ''}`}
        />
      ) : null}
      {patient.trustedPersonName ? (
        <Info
          label={S.patient.trustedPerson}
          value={`${patient.trustedPersonName}${patient.trustedPersonPhone ? ` · ${patient.trustedPersonPhone}` : ''}`}
        />
      ) : null}
      {patient.advanceDirectivesSummary?.trim() ? (
        <Info label={S.patient.advanceDirectives} value={patient.advanceDirectivesSummary.trim()} />
      ) : null}
      {patient.coverage ? (
        <Info label={S.patient.coverage} value={describeCoverage(patient.coverage)} />
      ) : null}
      {patient.coverage?.notes ? <Info label={S.coverage.notes} value={patient.coverage.notes} /> : null}
      {patient.allergiesSummary ? (
        <Info label={S.patient.allergies} value={patient.allergiesSummary} />
      ) : null}
      {patient.medicalHistorySummary ? (
        <Info label={S.patient.medicalHistory} value={patient.medicalHistorySummary} />
      ) : null}
      {patient.adminNotes ? <Info label={S.patient.adminNotes} value={patient.adminNotes} /> : null}
    </dl>
  )
}

/**
 * A birth date as it was known: an exact day reads as a date ("14 mai 1993"); a month, a year or an
 * estimated age keeps the form it was entered in rather than a precision it never had.
 */
function birthDateLabel(patient: Patient): string {
  if (patient.birthDatePrecision === 'day') return formatRecordedDate(patient.birthDate)
  return patient.birthDateRaw ?? patient.birthDate
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted">{label}</dt>
      <dd className="mt-1 break-words text-ink">{value}</dd>
    </div>
  )
}
