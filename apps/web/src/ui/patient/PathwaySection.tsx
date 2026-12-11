import { useCallback, useId, useState } from 'react'
import { AlertTriangle, GitBranch, Sparkles } from 'lucide-react'
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
  Button,
  Card,
  SectionHeading,
  Table,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { ProgramEnrollment, ProgramStateTransition } from '@kenelafia/domain/entities'
import { getProgram } from '@/clinical/catalog'
import type { ProgramDef, ProgramWorkflowDef } from '@kenelafia/domain/programs'
import {
  stateHistory,
  transitionDefects,
  type CurrentState,
  type TransitionDefectKind,
} from '@kenelafia/domain/programPathway'
import {
  duplicateEnrollments,
  listEnrollments,
  listTransitions,
  readCurrentStates,
  recordTransition,
} from '@/repo/programs'
import { userFacingError } from '@/ui/common/errorMessage'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { ROW_ACTION_CLASS, StatusMark } from './registerParts'

/**
 * Patient dossier — the care pathway: which programmes are open, where each workflow stands, since
 * when, and what moved it there.
 *
 * The engine writes transitions on its own when a visit closes. Each decision must stay visible and
 * correctable: `ruleCode` is written out on the line ("decided by the system", with the rule's
 * explanation under the table) rather than blending into a clinician's own decisions.
 *
 * Reads need `clinical:read`; changing a state needs `clinical:write`.
 */

const DEFECT_LABEL: Record<TransitionDefectKind, string> = {
  'after-terminal': S.pathway.defectAfterTerminal,
  'unknown-workflow': S.pathway.defectUnknownWorkflow,
  'unknown-state': S.pathway.defectUnknownState,
  'before-enrollment': S.pathway.defectBeforeEnrollment,
}

const HEADING = { title: S.pathway.title, icon: <GitBranch size={16} /> }

interface PathwayView {
  enrollment: ProgramEnrollment
  program: ProgramDef
  states: CurrentState[]
  transitions: ProgramStateTransition[]
  defectKinds: TransitionDefectKind[]
}

export function PathwaySection({
  rt,
  session,
  patientId,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
}) {
  const [editing, setEditing] = useState<{ enrollmentId: string; workflow: ProgramWorkflowDef } | null>(
    null,
  )

  const loadPathways = useCallback(async () => {
    const enrollments = await listEnrollments(rt.db, rt.repos, patientId)
    const views: PathwayView[] = []
    for (const enrollment of enrollments) {
      const program = getProgram(enrollment.programId)
      // A programme retired from the catalogue must not blank the dossier: skip the card, keep the
      // rest. The data is still on disk and comes back if the programme returns.
      if (!program?.workflows?.length) continue
      const transitions = await listTransitions(rt.db, rt.repos, enrollment.id)
      views.push({
        enrollment,
        program,
        transitions,
        states: await readCurrentStates(rt.db, rt.repos, enrollment),
        defectKinds: [
          ...new Set(transitionDefects(program, enrollment, transitions).map((d) => d.kind)),
        ],
      })
    }
    const duplicated = (await duplicateEnrollments(rt.db, rt.repos, patientId)).length > 0
    return { views, duplicated }
  }, [rt, patientId])
  const { data, loadError, reload } = useLoadable(loadPathways)

  if (!sessionCan(session, 'clinical:read')) return null
  // A failed read says so: "no pathway" would be a false statement about an open programme.
  if (loadError) {
    return (
      <LoadErrorCard
        title={<SectionHeading {...HEADING} className="mb-4" />}
        message={loadError}
        onRetry={() => void reload()}
      />
    )
  }
  if (data == null) return null
  const { views, duplicated } = data

  return (
    <Card {...HEADING} bodyClassName="flex flex-col gap-4">
      {duplicated && (
        <p role="alert" className="text-sm">
          <StatusMark icon={AlertTriangle} tone="warn">
            {S.pathway.duplicateWarning}
          </StatusMark>
        </p>
      )}

      {views.length === 0 ? (
        <p className="text-sm text-muted">{S.pathway.none}</p>
      ) : (
        <ul className="flex flex-col gap-6">
          {views.map((view) => (
            <ProgrammePathway
              key={view.enrollment.id}
              view={view}
              canWrite={sessionCan(session, 'clinical:write')}
              editing={editing}
              onEdit={setEditing}
              onSaved={async () => {
                setEditing(null)
                await reload()
              }}
              rt={rt}
              session={session}
            />
          ))}
        </ul>
      )}
    </Card>
  )
}

function ProgrammePathway({
  view,
  canWrite,
  editing,
  onEdit,
  onSaved,
  rt,
  session,
}: {
  view: PathwayView
  canWrite: boolean
  editing: { enrollmentId: string; workflow: ProgramWorkflowDef } | null
  onEdit: (e: { enrollmentId: string; workflow: ProgramWorkflowDef } | null) => void
  onSaved: () => Promise<void>
  rt: AppRuntime
  session: Session
}) {
  const { enrollment, program, states, transitions, defectKinds } = view
  const closed = enrollment.exitedAt != null
  const titleId = useId()
  const rows = states.flatMap((state) => {
    const workflow = program.workflows?.find((w) => w.code === state.workflowCode)
    if (!workflow) return []
    const stateDef = workflow.states.find((st) => st.code === state.stateCode)
    const last = [...stateHistory(transitions, enrollment.id, workflow.code)].at(-1)
    const written = transitions.find((t) => t.id === last?.transitionId)
    return [{ state, workflow, stateDef, bySystem: written?.ruleCode != null }]
  })
  const anyBySystem = rows.some((r) => r.bySystem)

  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 id={titleId} className="text-sm font-semibold text-ink">
          {program.frLabel}
        </h3>
        <span className="text-sm text-muted">
          {S.pathway.enrolledSince(formatRecordedDate(enrollment.enrolledAt))}
        </span>
      </div>

      {closed && (
        <p className="text-sm text-muted">
          {S.pathway.closed}
          {enrollment.outcome ? ` — ${S.pathway.outcome}: ${enrollment.outcome}` : ''}
        </p>
      )}

      {defectKinds.length > 0 && (
        <ul role="alert" className="flex flex-col gap-1 text-sm">
          {defectKinds.map((kind) => (
            <li key={kind}>
              <StatusMark icon={AlertTriangle} tone="warn">
                {DEFECT_LABEL[kind]}
              </StatusMark>
            </li>
          ))}
        </ul>
      )}

      <Table caption={program.frLabel} captionHidden>
        <thead>
          <tr>
            <th className={TH_CLASS}>{S.pathway.colWorkflow}</th>
            <th className={TH_CLASS}>{S.pathway.colState}</th>
            <th className={TH_CLASS}>{S.pathway.colSince}</th>
            <th className={TH_CLASS}>{S.pathway.colOrigin}</th>
            {canWrite && !closed ? (
              <th className={TH_CLASS}>
                <span className="sr-only">{S.common.columnActions}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ state, workflow, stateDef, bySystem }) => (
            <tr key={workflow.code} className={TR_CLASS}>
              <td className={`${TD_CLASS} text-muted`}>{workflow.frLabel}</td>
              <td className={TD_CLASS}>
                <span className="font-medium text-ink">{stateDef?.frLabel ?? state.stateCode}</span>
                {state.terminal && <span className="text-muted"> ({S.pathway.terminal})</span>}
              </td>
              <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                {formatRecordedDate(state.since)}
              </td>
              <td className={TD_CLASS}>
                {bySystem ? (
                  <StatusMark icon={Sparkles} tone="muted">
                    {S.pathway.bySystem}
                  </StatusMark>
                ) : null}
              </td>
              {canWrite && !closed ? (
                <td className={`${TD_CLASS} text-right`}>
                  <Button
                    variant="quiet"
                    className={ROW_ACTION_CLASS}
                    aria-describedby={titleId}
                    onPress={() => onEdit({ enrollmentId: enrollment.id, workflow })}
                  >
                    {S.pathway.change}
                  </Button>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </Table>
      {anyBySystem ? <p className="text-xs text-muted">{S.pathway.bySystemHint}</p> : null}

      {editing?.enrollmentId === enrollment.id && (
        <ChangeStateForm
          rt={rt}
          session={session}
          enrollmentId={enrollment.id}
          workflow={editing.workflow}
          current={states.find((st) => st.workflowCode === editing.workflow.code)?.stateCode}
          onCancel={() => onEdit(null)}
          onSaved={onSaved}
        />
      )}

      <details>
        <summary className="cursor-pointer rounded-sm text-sm text-muted transition-colors hover:text-ink">
          {S.pathway.history}
        </summary>
        <HistoryList view={view} />
      </details>
    </li>
  )
}

function HistoryList({ view }: { view: PathwayView }) {
  const { program, enrollment, transitions } = view
  const rows = (program.workflows ?? []).flatMap((workflow) =>
    stateHistory(transitions, enrollment.id, workflow.code).map((interval) => ({
      key: `${workflow.code}-${interval.transitionId}`,
      workflow: workflow.frLabel,
      label: workflow.states.find((s) => s.code === interval.stateCode)?.frLabel ?? interval.stateCode,
      from: interval.from,
      bySystem: transitions.find((t) => t.id === interval.transitionId)?.ruleCode != null,
    })),
  )
  if (rows.length === 0) {
    return <p className="mt-2 text-sm text-muted">{S.pathway.historyEmpty}</p>
  }
  return (
    <ul className="mt-2 flex flex-col gap-1 text-sm text-ink">
      {rows.map((row) => (
        <li key={row.key}>
          <span className="tabular-nums text-muted">{formatRecordedDate(row.from)}</span> —{' '}
          {row.workflow} : {row.label}
          {row.bySystem ? <span className="text-muted"> ({S.pathway.bySystem})</span> : null}
        </li>
      ))}
    </ul>
  )
}

function ChangeStateForm({
  rt,
  session,
  enrollmentId,
  workflow,
  current,
  onCancel,
  onSaved,
}: {
  rt: AppRuntime
  session: Session
  enrollmentId: string
  workflow: ProgramWorkflowDef
  current?: string
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  // The state the workflow is already in is excluded: `recordTransition` refuses it as a no-op, and
  // offering a choice the system will silently drop is worse than not offering it.
  const options = workflow.states.filter((s) => s.code !== current)
  const [stateCode, setStateCode] = useState(options[0]?.code ?? '')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return (
    <form
      className="flex max-w-2xl flex-wrap items-end gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        setBusy(true)
        setError(null)
        void recordTransition(
          rt.db,
          rt.repos,
          { enrollmentId, workflowCode: workflow.code, stateCode, reason: reason || undefined },
          session.ctx,
        )
          .then(onSaved)
          .catch((err: unknown) => setError(userFacingError(err)))
          .finally(() => setBusy(false))
      }}
    >
      <label className="flex min-w-48 flex-1 flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>
          {S.pathway.changeState} — {workflow.frLabel}
        </span>
        <select className={FIELD_CLASS} value={stateCode} onChange={(e) => setStateCode(e.target.value)}>
          {options.map((s) => (
            <option key={s.code} value={s.code}>
              {s.frLabel}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-48 flex-1 flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>{S.pathway.reason}</span>
        <input className={FIELD_CLASS} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <Button type="submit" isDisabled={busy || stateCode === ''}>
        {S.pathway.save}
      </Button>
      <Button variant="quiet" onPress={onCancel}>
        {S.pathway.cancel}
      </Button>
      {error != null && (
        <p role="alert" className="w-full text-sm text-alert">
          {error}
        </p>
      )}
    </form>
  )
}
