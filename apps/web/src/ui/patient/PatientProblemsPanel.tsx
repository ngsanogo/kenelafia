import { useCallback, useState, type FormEvent } from 'react'
import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleMinus,
  ClipboardList,
  Plus,
  X,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react'
import {
  Button,
  Card,
  SectionHeading,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import { DiagnosisPickField, type DiagnosisPick } from '@/ui/common/DiagnosisPickField'
import { listPatientProblems, type PatientProblem } from '@/repo/patientProblems'
import {
  recordCondition,
  resolveCondition,
  reactivateCondition,
  markConditionEnteredInError,
  UnknownDiagnosisCodeError,
} from '@/repo/conditions'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { LINK_CLASS, ROW_ACTION_CLASS, StatusMark, type StatusTone } from './registerParts'

const HEADING = {
  title: S.patient.problemsTitle,
  icon: <ClipboardList size={16} />,
  description: S.patient.problemsHint,
}

/**
 * Projected visit diagnoses unioned with the curated problem list (`clinical:read` /
 * `clinical:write`). Projected ≠ live until curated. Load failure must not look empty; empty still
 * shows the section so a writer can add the first problem.
 *
 * The ICD-10 column appears only when the operator's coding pack supplies codes (⛔ §7: candidates,
 * to be validated); otherwise a column that could only ever be empty is left out.
 */
export function PatientProblemsPanel({
  rt,
  session,
  patientId,
  onOpenEncounter,
  onChanged,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
  /** When set, each row links to the most recent encounter where the diagnosis was recorded. */
  onOpenEncounter?: (encounterId: string) => void
  onChanged?: () => void
}) {
  const confirm = useConfirm()
  const loadProblems = useCallback(
    () => listPatientProblems(rt.db, rt.repos, patientId),
    [rt, patientId],
  )
  const {
    data: rows,
    loadError,
    reload,
  } = useLoadable(loadProblems, {
    fallbackMessage: S.patient.problemsLoadError,
  })
  const [showForm, setShowForm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canWrite = sessionCan(session, 'clinical:write')

  async function afterMutation() {
    void reload()
    onChanged?.()
  }

  async function handleCurate(p: PatientProblem) {
    setBusy(true)
    setError(null)
    try {
      await recordCondition(
        rt.db,
        rt.repos,
        { patientId, conceptCode: p.conceptCode, code: p.code },
        session.ctx,
      )
      await afterMutation()
    } catch (e) {
      if (e instanceof UnknownDiagnosisCodeError) setError(S.patient.problemsUnknownCode)
      else setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleResolve(conditionId: string) {
    if (!(await confirm({ message: S.patient.problemsResolveConfirm }))) return
    setBusy(true)
    setError(null)
    try {
      await resolveCondition(rt.db, rt.repos, conditionId, session.ctx)
      await afterMutation()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleReactivate(conditionId: string) {
    setBusy(true)
    setError(null)
    try {
      await reactivateCondition(rt.db, rt.repos, conditionId, session.ctx)
      await afterMutation()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleEnteredInError(conditionId: string) {
    if (!(await confirm({ message: S.patient.problemsEnteredInErrorConfirm, danger: true }))) return
    setBusy(true)
    setError(null)
    try {
      await markConditionEnteredInError(rt.db, rt.repos, conditionId, session.ctx)
      await afterMutation()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  if (loadError) {
    return (
      <LoadErrorCard
        title={<SectionHeading {...HEADING} className="mb-4" />}
        message={loadError}
        onRetry={() => void reload()}
      />
    )
  }

  if (rows == null) {
    return (
      <Card {...HEADING}>
        <ListSkeleton rows={2} />
      </Card>
    )
  }

  const showCode = rows.some((p) => p.icd10)

  return (
    <Card
      {...HEADING}
      action={
        canWrite ? (
          <Button variant="secondary" onPress={() => setShowForm((v) => !v)} isDisabled={busy}>
            {showForm ? <X size={16} aria-hidden /> : <Plus size={16} aria-hidden />}{' '}
            {showForm ? S.common.cancel : S.patient.problemsAdd}
          </Button>
        ) : null
      }
      bodyClassName="flex flex-col gap-4"
    >
      {showForm && canWrite ? (
        <ProblemRecordForm
          busy={busy}
          onSubmit={async (input) => {
            setBusy(true)
            setError(null)
            try {
              await recordCondition(rt.db, rt.repos, { patientId, ...input }, session.ctx)
              setShowForm(false)
              await afterMutation()
            } catch (e) {
              if (e instanceof UnknownDiagnosisCodeError) setError(S.patient.problemsUnknownCode)
              else setError(userFacingError(e))
            } finally {
              setBusy(false)
            }
          }}
        />
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-alert">
          {error}
        </p>
      ) : null}

      {rows.length === 0 ? (
        <p className="text-sm text-muted">{S.patient.problemsEmpty}</p>
      ) : (
        <Table caption={S.patient.problemsTitle} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.patient.problemsDiagnosisLabel}</th>
              {showCode ? <th className={TH_CLASS}>{S.patient.problemsColCode}</th> : null}
              <th className={TH_CLASS}>{S.common.columnStatus}</th>
              <th className={TH_CLASS}>{S.common.columnDate}</th>
              {canWrite ? (
                <th className={TH_CLASS}>
                  <span className="sr-only">{S.common.columnActions}</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <ProblemRow
                key={p.conditionId ?? `${p.conceptCode}:${p.code}`}
                problem={p}
                showCode={showCode}
                canWrite={canWrite}
                busy={busy}
                onOpenEncounter={onOpenEncounter}
                onCurate={() => void handleCurate(p)}
                onResolve={() => (p.conditionId ? void handleResolve(p.conditionId) : undefined)}
                onReactivate={() => (p.conditionId ? void handleReactivate(p.conditionId) : undefined)}
                onEnteredInError={() =>
                  p.conditionId ? void handleEnteredInError(p.conditionId) : undefined
                }
              />
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  )
}

/** Projected rows use a dashed ring — recorded at a visit, not yet curated as live. */
function problemStatus(p: PatientProblem): { label: string; icon: LucideIcon; tone: StatusTone } {
  if (p.conditionId == null || p.clinicalStatus == null) {
    return { label: S.patient.problemsStatusProjected, icon: CircleDashed, tone: 'muted' }
  }
  switch (p.clinicalStatus) {
    case 'active':
      return { label: S.patient.problemsStatusActive, icon: CircleDot, tone: 'ink' }
    case 'recurrence':
      return { label: S.patient.problemsStatusRecurrence, icon: RotateCcw, tone: 'ink' }
    case 'resolved':
      return { label: S.patient.problemsStatusResolved, icon: CircleCheck, tone: 'muted' }
    case 'inactive':
    case 'remission':
      return { label: S.patient.problemsStatusInactive, icon: CircleMinus, tone: 'muted' }
    default:
      return { label: S.patient.problemsStatusProjected, icon: CircleDashed, tone: 'muted' }
  }
}

function ProblemRow({
  problem: p,
  showCode,
  canWrite,
  busy,
  onOpenEncounter,
  onCurate,
  onResolve,
  onReactivate,
  onEnteredInError,
}: {
  problem: PatientProblem
  showCode: boolean
  canWrite: boolean
  busy: boolean
  onOpenEncounter?: (encounterId: string) => void
  onCurate: () => void
  onResolve: () => void
  onReactivate: () => void
  onEnteredInError: () => void
}) {
  const curated = p.conditionId != null
  const active = curated && (p.clinicalStatus === 'active' || p.clinicalStatus === 'recurrence')
  const resolved = p.clinicalStatus === 'resolved'
  const status = problemStatus(p)

  return (
    <tr className={TR_CLASS}>
      <td className={TD_CLASS}>
        {onOpenEncounter && p.lastEncounterId ? (
          <button
            type="button"
            className={`${LINK_CLASS} ${active ? 'font-semibold' : ''}`}
            onClick={() => onOpenEncounter(p.lastEncounterId!)}
          >
            {p.label}
          </button>
        ) : (
          <span className={`text-ink ${active ? 'font-semibold' : ''}`}>{p.label}</span>
        )}
      </td>
      {showCode ? <td className={`${TD_CLASS} tabular-nums text-muted`}>{p.icd10 ?? ''}</td> : null}
      <td className={`${TD_CLASS} whitespace-nowrap`}>
        <StatusMark icon={status.icon} tone={status.tone}>
          {status.label}
        </StatusMark>
      </td>
      <td className={`${TD_CLASS} tabular-nums text-muted`}>
        {p.count > 1
          ? fmt(S.patient.problemsSeen, { n: p.count, date: formatRecordedDate(p.lastSeen) })
          : p.count === 1
            ? fmt(S.patient.problemsSeenOnce, { date: formatRecordedDate(p.lastSeen) })
            : p.abatementDate
              ? fmt(S.patient.problemsResolvedOn, { date: formatRecordedDate(p.abatementDate) })
              : fmt(S.patient.problemsSeenOnce, { date: formatRecordedDate(p.lastSeen) })}
      </td>
      {canWrite ? (
        <td className={`${TD_CLASS} space-x-1 whitespace-nowrap text-right`}>
          {!curated ? (
            <Button variant="quiet" className={ROW_ACTION_CLASS} onPress={onCurate} isDisabled={busy}>
              {S.patient.problemsCurate}
            </Button>
          ) : null}
          {active ? (
            <>
              <Button variant="quiet" className={ROW_ACTION_CLASS} onPress={onResolve} isDisabled={busy}>
                {S.patient.problemsResolve}
              </Button>
              <Button
                variant="quiet"
                className={ROW_ACTION_CLASS}
                onPress={onEnteredInError}
                isDisabled={busy}
              >
                {S.patient.problemsEnteredInError}
              </Button>
            </>
          ) : null}
          {resolved ? (
            <Button
              variant="quiet"
              className={ROW_ACTION_CLASS}
              onPress={onReactivate}
              isDisabled={busy}
            >
              {S.patient.problemsReactivate}
            </Button>
          ) : null}
        </td>
      ) : null}
    </tr>
  )
}

function ProblemRecordForm({
  busy,
  onSubmit,
}: {
  busy: boolean
  onSubmit: (input: { conceptCode: string; code: string }) => Promise<void>
}) {
  const [selected, setSelected] = useState<DiagnosisPick | null>(null)

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!selected) return
    void onSubmit({ conceptCode: selected.conceptCode, code: selected.answer.code })
  }

  return (
    <form className="flex max-w-2xl flex-col gap-4" onSubmit={submit}>
      <DiagnosisPickField
        label={S.patient.problemsDiagnosisLabel}
        selected={selected}
        onSelect={setSelected}
        autoFocus
      />
      <div className="flex gap-2">
        <Button type="submit" isDisabled={busy || !selected}>
          {S.patient.problemsSave}
        </Button>
      </div>
    </form>
  )
}
