import { useCallback, useId } from 'react'
import { Lock } from 'lucide-react'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Encounter, Patient } from '@kenelafia/domain/entities'
import { concurrentActiveConceptCodes, encounterObservations } from '@/repo/clinical'
import { buildConsultationReport } from '@/reports/consultationReport'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadable } from '@/ui/common/useLoadable'
import { nowIso } from '@/core/clock'
import { ConcurrentMeasuresBanner } from '@/ui/patient/ConcurrentMeasuresBanner'

/**
 * Read-only finished/cancelled visit from observations via `buildConsultationReport` — never an
 * editable form. Writes belong in a signed report or amendment.
 */
export function ClosedVisitSummary({
  rt,
  patient,
  encounter,
}: {
  rt: AppRuntime
  patient: Patient
  encounter: Encounter
}) {
  const headingId = useId()
  const load = useCallback(async () => {
    const observations = await encounterObservations(rt.db, rt.repos, encounter.id)
    return {
      lines: buildConsultationReport({
        patient,
        // Flowsheets omit cancelled visits; this summary is about the visit itself, so force finished.
        encounter: { ...encounter, status: 'finished' },
        observations,
        practitionerName: '',
        at: nowIso(),
      }).observations,
      concurrentConcepts: concurrentActiveConceptCodes(observations),
    }
  }, [rt, patient, encounter])
  const { data, loadError } = useLoadable(load, { fallbackMessage: S.errors.generic })
  const lines = data?.lines
  const concurrentConcepts = data?.concurrentConcepts ?? []

  const status =
    encounter.status === 'cancelled'
      ? S.encounter.closedCancelled
      : fmt(S.encounter.closedFinished, {
          date: formatRecordedDate(encounter.periodEnd ?? encounter.periodStart),
        })

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-base font-semibold text-ink">
          {S.encounter.closedTitle}
        </h3>
        <p className="flex items-start gap-2 text-sm text-muted">
          <span className="flex h-5 shrink-0 items-center">
            <Lock size={16} aria-hidden />
          </span>
          <span>{status}</span>
        </p>
      </div>
      <ConcurrentMeasuresBanner conceptCodes={concurrentConcepts} />
      {loadError ? (
        <p role="alert" className="text-sm text-alert">
          {loadError}
        </p>
      ) : lines == null ? (
        <ListSkeleton rows={4} />
      ) : lines.length === 0 ? (
        <p className="text-sm text-muted">{S.encounter.closedEmpty}</p>
      ) : (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[minmax(10rem,auto)_1fr]">
          {lines.map((line) => (
            <div key={line.label} className="contents">
              <dt className="text-sm text-muted">{line.label}</dt>
              <dd className="text-sm font-medium break-words whitespace-pre-wrap text-ink">
                {line.value}
                {line.unit ? <span className="font-normal text-muted"> {line.unit}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}
