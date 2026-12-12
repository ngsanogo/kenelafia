import { ArrowLeft, AlertTriangle } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { DuplicateMatch } from './DuplicateMatch'
import { formatAge, formatPatientName, genderLabel } from './patientLabels'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'
import type { DuplicateCandidate } from '@/repo/patientIndex'

/** Duplicate review — never blocks; open existing or create anyway. */
export function PatientDuplicateReview({
  candidates,
  onOpenExisting,
  onCreateAnyway,
  onBack,
}: {
  candidates: DuplicateCandidate[]
  onOpenExisting: (id: string) => void
  onCreateAnyway: () => void
  onBack: () => void
}) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-ink">
          <AlertTriangle size={24} className="shrink-0 text-warn" aria-hidden />
          {S.patient.dupTitle}
        </h1>
        <p className="mt-1 text-sm text-muted">{S.patient.dupIntro}</p>
      </div>

      <ul className="flex flex-col gap-2">
        {candidates.map(({ patient, match }) => {
          return (
            <li
              key={patient.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 sm:flex-nowrap"
            >
              <div className="min-w-0 text-sm sm:flex-1">
                <p className="font-semibold break-words text-ink">{formatPatientName(patient)}</p>
                <p className="text-muted">
                  <span className="tabular-nums">
                    {formatDisplayReadableId(patient.readableId, patient.provisionalIdentity)}
                  </span>{' '}
                  · {genderLabel(patient.gender)} ·{' '}
                  {formatAge(patient.birthDate, patient.birthDateEstimated)}
                  {patient.village ? ` · ${patient.village}` : ''}
                </p>
                <DuplicateMatch match={match} />
              </div>
              <Button className="shrink-0" onPress={() => onOpenExisting(patient.id)}>
                {S.patient.dupOpenExisting}
              </Button>
            </li>
          )
        })}
      </ul>

      <div className="flex flex-wrap gap-2">
        <Button variant="quiet" onPress={onBack}>
          <ArrowLeft size={16} aria-hidden /> {S.common.back}
        </Button>
        <Button variant="danger" onPress={onCreateAnyway}>
          {S.patient.dupCreateAnyway}
        </Button>
      </div>
    </div>
  )
}
