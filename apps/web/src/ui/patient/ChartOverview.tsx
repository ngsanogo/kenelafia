import { useCallback, useState, type ReactNode } from 'react'
import { ClipboardList, History, Pill } from 'lucide-react'
import { Button, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import { formatMedicationLabel } from '@kenelafia/domain/prescription'
import { listPatientProblems, type PatientProblem } from '@/repo/patientProblems'
import { recordCondition } from '@/repo/conditions'
import { listPatientCurrentPrescriptions } from '@/repo/prescriptions'
import { currentTreatments } from './currentTreatments'
import { lastFinishedVisit } from '@/repo/patientSummary'
import { encounterListAccessForSession } from '@/repo/clinical'
import { encounterPractitionerName } from '@/auth/practitioners'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { userFacingError } from '@/ui/common/errorMessage'
import { useLoadable } from '@/ui/common/useLoadable'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { ROW_ACTION_CLASS } from './registerParts'
import { ExternalTreatments } from './ExternalTreatments'

/** How many visit diagnoses the summary lists; the full list is on the Dossier tab. */
const RECENT_DIAGNOSES = 5

/**
 * Summary head: curated problems, treatments, last visit. Visit diagnoses are a projection, listed
 * apart so they can be promoted. Each part reports a failed read — never a false "none".
 */
export function ChartOverview({
  rt,
  session,
  patient,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
}) {
  return (
    <div className="grid gap-x-8 gap-y-6 lg:grid-cols-3">
      <ProblemsPart rt={rt} session={session} patient={patient} />
      <TreatmentsPart rt={rt} session={session} patient={patient} />
      <LastVisitPart rt={rt} session={session} patient={patient} />
    </div>
  )
}

function Part({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <SectionHeading level="h3" icon={icon} title={title} />
      {children}
    </section>
  )
}

function ReadState({ loadError }: { loadError: string | null }) {
  return loadError ? (
    <p role="alert" className="text-sm text-alert">
      {S.summary.readFailed}
    </p>
  ) : (
    <ListSkeleton rows={2} />
  )
}

function ProblemsPart({ rt, session, patient }: { rt: AppRuntime; session: Session; patient: Patient }) {
  const load = useCallback(() => listPatientProblems(rt.db, rt.repos, patient.id), [rt, patient.id])
  const { data: problems, loadError, reload } = useLoadable(load)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const canWrite = sessionCan(session, 'clinical:write')

  async function addToActive(p: PatientProblem) {
    setBusyKey(p.code)
    setError(null)
    try {
      await recordCondition(
        rt.db,
        rt.repos,
        {
          patientId: patient.id,
          conceptCode: p.conceptCode,
          code: p.code,
          encounterId: p.lastEncounterId,
        },
        session.ctx,
      )
      await reload()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusyKey(null)
    }
  }

  const active = problems?.filter((p) => p.clinicalStatus === 'active') ?? []
  // Visit-coded, not curated — candidates to promote into active problems.
  const recorded = (problems?.filter((p) => p.clinicalStatus == null) ?? []).slice(0, RECENT_DIAGNOSES)

  return (
    <Part title={S.summary.problemsTitle} icon={<ClipboardList size={16} />}>
      {problems == null ? (
        <ReadState loadError={loadError} />
      ) : (
        <>
          {active.length === 0 ? (
            <p className="text-sm text-muted">{S.summary.problemsNone}</p>
          ) : (
            <ul aria-label={S.summary.problemsTitle} className="flex flex-col gap-1 text-sm">
              {active.map((p) => (
                <li key={`${p.conceptCode}-${p.code}`} className="font-semibold text-ink">
                  {p.label}
                  {p.icd10 ? <span className="font-normal text-muted"> · {p.icd10}</span> : null}
                </li>
              ))}
            </ul>
          )}
          {recorded.length > 0 ? (
            <div className="mt-2 flex flex-col gap-1">
              <h4 className="text-sm font-medium text-muted">{S.summary.recordedTitle}</h4>
              <ul aria-label={S.summary.recordedTitle} className="flex flex-col gap-1 text-sm">
                {recorded.map((p) => (
                  <li
                    key={`${p.conceptCode}-${p.code}`}
                    className="flex flex-wrap items-center justify-between gap-x-3"
                  >
                    <span className="min-w-0 text-ink">
                      {p.label}
                      {p.icd10 ? <span className="text-muted"> · {p.icd10}</span> : null}
                      <span className="text-muted">
                        {' '}
                        — {fmt(S.summary.recordedOn, { date: formatRecordedDate(p.lastSeen) })}
                      </span>
                    </span>
                    {canWrite ? (
                      <Button
                        variant="quiet"
                        className={ROW_ACTION_CLASS}
                        isDisabled={busyKey != null}
                        onPress={() => void addToActive(p)}
                        aria-label={`${S.summary.addToProblems} : ${p.label}`}
                      >
                        {S.summary.addToProblems}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-alert">
              {error}
            </p>
          ) : null}
        </>
      )}
    </Part>
  )
}

function TreatmentsPart({
  rt,
  session,
  patient,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
}) {
  const load = useCallback(
    () => listPatientCurrentPrescriptions(rt.db, rt.repos, patient.id),
    [rt, patient.id],
  )
  const { data: prescriptions, loadError } = useLoadable(load)
  return (
    <Part title={S.summary.treatmentsTitle} icon={<Pill size={16} />}>
      {prescriptions == null ? (
        <ReadState loadError={loadError} />
      ) : prescriptions.length === 0 ? (
        <p className="text-sm text-muted">{S.summary.treatmentsNone}</p>
      ) : (
        <ul aria-label={S.summary.treatmentsTitle} className="flex flex-col gap-2 text-sm">
          {currentTreatments(prescriptions).map(({ key, line, count, lastPrescribedAt }) => (
            <li key={key} className="flex flex-col">
              <span className="text-ink">
                <span className="font-semibold">{formatMedicationLabel(line)}</span>
                {line.dosage ? <span className="text-muted"> — {line.dosage}</span> : null}
              </span>
              <span className="text-xs text-muted">
                {count > 1
                  ? fmt(S.summary.prescribedTimes, {
                      n: count,
                      date: formatRecordedDate(lastPrescribedAt),
                    })
                  : fmt(S.summary.prescribedOn, { date: formatRecordedDate(lastPrescribedAt) })}
              </span>
            </li>
          ))}
        </ul>
      )}
      <ExternalTreatments rt={rt} session={session} patientId={patient.id} />
    </Part>
  )
}

function LastVisitPart({
  rt,
  session,
  patient,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
}) {
  const load = useCallback(async () => {
    const last = await lastFinishedVisit(
      rt.db,
      rt.repos,
      patient.id,
      encounterListAccessForSession(session),
    )
    if (!last) return { last: null, clinician: '' }
    return { last, clinician: await encounterPractitionerName(rt, last.encounter, '—') }
  }, [rt, patient.id, session])
  const { data, loadError } = useLoadable(load)
  return (
    <Part title={S.summary.lastVisitTitle} icon={<History size={16} />}>
      {data == null ? (
        <ReadState loadError={loadError} />
      ) : data.last == null ? (
        <p className="text-sm text-muted">{S.summary.lastVisitNone}</p>
      ) : (
        <div className="flex flex-col gap-1 text-sm">
          <p className="font-semibold text-ink">
            {[
              formatRecordedDate(data.last.encounter.periodStart),
              data.last.encounter.type.text,
              data.clinician,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {data.last.motive ? (
              <>
                <dt className="text-muted">{S.summary.lastVisitMotive}</dt>
                <dd className="break-words text-ink">{data.last.motive}</dd>
              </>
            ) : null}
            {data.last.diagnoses.length > 0 ? (
              <>
                <dt className="text-muted">{S.summary.lastVisitConclusion}</dt>
                <dd className="break-words text-ink">{data.last.diagnoses.join(', ')}</dd>
              </>
            ) : null}
            {data.last.plan ? (
              <>
                <dt className="text-muted">{S.summary.lastVisitPlan}</dt>
                <dd className="break-words whitespace-pre-wrap text-ink">{data.last.plan}</dd>
              </>
            ) : null}
          </dl>
        </div>
      )}
    </Part>
  )
}
