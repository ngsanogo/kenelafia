import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CircleCheck, CircleMinus, Plus, X } from 'lucide-react'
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
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type {
  AllergyCriticality,
  AllergyIntolerance,
  AllergyReactionSeverity,
} from '@kenelafia/domain/entities'
import { ALLERGEN_CATALOG, getAllergen } from '@kenelafia/domain/reference/allergyCatalog'
import { filterAnswers } from '@/forms/codedSearch'
import type { AnswerDef } from '@/clinical/types'
import {
  listPatientAllergies,
  recordAllergy,
  resolveAllergy,
  AllergenLabelRequiredError,
  AllergyAlreadyActiveError,
  UnknownAllergenError,
} from '@/repo/allergies'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { conceptLabel } from '@/clinical/conceptNames'
import { ROW_ACTION_CLASS, StatusMark } from './registerParts'

const ALLERGEN_ANSWERS: AnswerDef[] = ALLERGEN_CATALOG.map((a) => ({
  code: a.code,
  frLabel: a.frLabel,
  keywords: a.keywords,
}))

const CATEGORY_LABEL: Record<AllergyIntolerance['category'], string> = {
  medication: S.allergy.categoryMedication,
  food: S.allergy.categoryFood,
  environment: S.allergy.categoryEnvironment,
  biologic: S.allergy.categoryBiologic,
  other: S.allergy.categoryOther,
}

const SEVERITY_LABEL: Record<AllergyReactionSeverity, string> = {
  mild: S.allergy.severityMild,
  moderate: S.allergy.severityModerate,
  severe: S.allergy.severitySevere,
}

/**
 * Structured allergies: active rows alert; resolved/inactive stay visible (struck through).
 * Read `clinical:read`; mutate `clinical:write`.
 */
export function PatientAllergiesPanel({
  rt,
  session,
  patientId,
  encounterId,
  suggestion,
  onChanged,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
  /** Encounter id when recording from inside a visit. */
  encounterId?: string
  /** Prefill from free-text allergy in a visit; a new `key` reopens the form. */
  suggestion?: { text: string; key: number }
  onChanged?: () => void
}) {
  const loadAllergies = useCallback(
    () => listPatientAllergies(rt.db, rt.repos, patientId),
    [rt, patientId],
  )
  const { data: rows, loadError, reload } = useLoadable(loadAllergies)
  const [showForm, setShowForm] = useState(false)
  const [formQuery, setFormQuery] = useState('')
  const [suggestionKey, setSuggestionKey] = useState<number | undefined>(undefined)
  // Derived state during render: new suggestion opens the form on its text.
  if (suggestion && suggestion.key !== suggestionKey) {
    setSuggestionKey(suggestion.key)
    setFormQuery(suggestion.text)
    setShowForm(true)
  }
  const [resolvingId, setResolvingId] = useState<string | null>(null)
  const [resolveReason, setResolveReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canWrite = sessionCan(session, 'clinical:write')

  const active = rows?.filter((a) => a.clinicalStatus === 'active') ?? []
  const history = rows?.filter((a) => a.clinicalStatus !== 'active') ?? []

  async function handleResolve(id: string) {
    setBusy(true)
    setError(null)
    try {
      await resolveAllergy(rt.db, rt.repos, id, session.ctx, {
        reason: resolveReason.trim() || undefined,
      })
      setResolvingId(null)
      setResolveReason('')
      void reload()
      onChanged?.()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  const title = S.allergy.panelTitle
  const heading = {
    title,
    icon: <AlertTriangle size={16} className="text-alert" />,
    description: S.allergy.panelHint,
  }

  if (loadError)
    return (
      <LoadErrorCard
        title={<SectionHeading {...heading} className="mb-4" />}
        message={loadError}
        onRetry={() => void reload()}
      />
    )
  if (rows == null) return <ListSkeleton rows={3} />

  return (
    <Card
      {...heading}
      action={
        canWrite ? (
          <Button
            variant="secondary"
            onPress={() => {
              setFormQuery('')
              setShowForm((v) => !v)
            }}
            isDisabled={busy}
          >
            {showForm ? <X size={16} aria-hidden /> : <Plus size={16} aria-hidden />}{' '}
            {showForm ? S.common.cancel : S.allergy.addBtn}
          </Button>
        ) : null
      }
      bodyClassName="flex flex-col gap-4"
    >
      {showForm && canWrite ? (
        <AllergyRecordForm
          key={`${suggestionKey ?? 0}-${formQuery}`}
          busy={busy}
          initialQuery={formQuery}
          onSubmit={async (input) => {
            setBusy(true)
            setError(null)
            try {
              await recordAllergy(rt.db, rt.repos, { patientId, encounterId, ...input }, session.ctx)
              setShowForm(false)
              void reload()
              onChanged?.()
            } catch (e) {
              if (e instanceof AllergenLabelRequiredError) setError(S.allergy.customLabelRequired)
              else if (e instanceof AllergyAlreadyActiveError) setError(S.allergy.alreadyActive)
              else if (e instanceof UnknownAllergenError) setError(S.allergy.unknownAllergen)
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

      {active.length === 0 && history.length === 0 ? (
        <p className="text-sm text-muted">{S.allergy.empty}</p>
      ) : (
        <Table caption={title} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.allergy.allergenLabel}</th>
              <th className={TH_CLASS}>{S.allergy.colCategory}</th>
              <th className={TH_CLASS}>{S.allergy.colReaction}</th>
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
            {active.map((a) => (
              <AllergyRow
                key={a.id}
                row={a}
                canWrite={canWrite}
                busy={busy}
                resolving={resolvingId === a.id}
                resolveReason={resolveReason}
                onResolveReasonChange={setResolveReason}
                onBeginResolve={() => {
                  setResolvingId(a.id)
                  setResolveReason('')
                  setError(null)
                }}
                onCancelResolve={() => {
                  setResolvingId(null)
                  setResolveReason('')
                }}
                onConfirmResolve={() => {
                  void handleResolve(a.id)
                }}
              />
            ))}
            {history.map((a) => (
              <AllergyRow key={a.id} row={a} canWrite={canWrite} busy={false} />
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  )
}

function AllergyStatus({ status }: { status: AllergyIntolerance['clinicalStatus'] }) {
  if (status === 'active') {
    return (
      <StatusMark icon={AlertTriangle} tone="alert">
        {S.allergy.statusActive}
      </StatusMark>
    )
  }
  return (
    <StatusMark icon={status === 'resolved' ? CircleCheck : CircleMinus} tone="muted">
      {status === 'resolved' ? S.allergy.statusResolved : S.allergy.statusInactive}
    </StatusMark>
  )
}

function AllergyRow({
  row,
  canWrite,
  busy,
  resolving,
  resolveReason,
  onResolveReasonChange,
  onBeginResolve,
  onCancelResolve,
  onConfirmResolve,
}: {
  row: AllergyIntolerance
  canWrite: boolean
  busy: boolean
  resolving?: boolean
  resolveReason?: string
  onResolveReasonChange?: (value: string) => void
  onBeginResolve?: () => void
  onCancelResolve?: () => void
  onConfirmResolve?: () => void
}) {
  const inactive = row.clinicalStatus !== 'active'
  const reasonId = useId()
  const reasonRef = useRef<HTMLInputElement>(null)
  const canResolve = canWrite && row.clinicalStatus === 'active' && onBeginResolve != null
  useEffect(() => {
    if (canResolve && resolving) reasonRef.current?.focus()
  }, [canResolve, resolving])
  return (
    <>
      <tr className={TR_CLASS}>
        <td className={TD_CLASS}>
          <span className={inactive ? 'text-muted line-through' : 'font-semibold text-ink'}>
            {row.allergenLabel}
          </span>
          {row.notes ? <span className="block text-xs text-muted">{row.notes}</span> : null}
          {inactive && row.resolveReason ? (
            <span className="block text-xs text-muted">
              {fmt(S.allergy.resolveReasonShown, { reason: row.resolveReason })}
            </span>
          ) : null}
        </td>
        <td className={`${TD_CLASS} text-muted`}>{CATEGORY_LABEL[row.category]}</td>
        <td className={TD_CLASS}>
          {row.reaction ?? ''}
          {row.reactionSeverity ? (
            <span className="text-muted">
              {row.reaction ? ' · ' : ''}
              {SEVERITY_LABEL[row.reactionSeverity]}
            </span>
          ) : null}
        </td>
        <td className={TD_CLASS}>
          <AllergyStatus status={row.clinicalStatus} />
        </td>
        <td className={`${TD_CLASS} text-muted tabular-nums`}>
          {inactive
            ? fmt(S.allergy.resolvedOn, { date: formatRecordedDay(row.resolvedAt ?? row.updatedAt) })
            : fmt(S.allergy.recordedOn, { date: formatRecordedDay(row.recordedAt) })}
        </td>
        {canWrite ? (
          <td className={`${TD_CLASS} text-right`}>
            {canResolve && !resolving ? (
              <Button
                variant="quiet"
                className={ROW_ACTION_CLASS}
                onPress={() => onBeginResolve()}
                isDisabled={busy}
              >
                {S.allergy.resolveBtn}
              </Button>
            ) : null}
          </td>
        ) : null}
      </tr>
      {canResolve && resolving ? (
        <tr>
          <td colSpan={6} className="px-3 pb-4">
            <label htmlFor={reasonId} className={`block pb-2 ${FIELD_LABEL_CLASS}`}>
              {S.allergy.resolveReasonLabel}
            </label>
            <input
              ref={reasonRef}
              id={reasonId}
              value={resolveReason ?? ''}
              onChange={(e) => onResolveReasonChange?.(e.target.value)}
              placeholder={S.allergy.resolveReasonPlaceholder}
              className={`${FIELD_CLASS} max-w-xl`}
            />
            <div className="flex flex-wrap gap-2 pt-3">
              <Button onPress={() => onConfirmResolve?.()} isDisabled={busy}>
                {S.allergy.resolveConfirmBtn}
              </Button>
              <Button variant="quiet" onPress={() => onCancelResolve?.()} isDisabled={busy}>
                {S.common.cancel}
              </Button>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  )
}

function AllergyRecordForm({
  busy,
  initialQuery = '',
  onSubmit,
}: {
  busy: boolean
  initialQuery?: string
  onSubmit: (input: {
    allergenCode: string
    customLabel?: string
    reaction?: string
    reactionSeverity?: AllergyReactionSeverity
    criticality?: AllergyCriticality
    notes?: string
  }) => Promise<void>
}) {
  const [query, setQuery] = useState(initialQuery)
  const [selectedCode, setSelectedCode] = useState('')
  const [customLabel, setCustomLabel] = useState('')
  const [reaction, setReaction] = useState('')
  const [severity, setSeverity] = useState<AllergyReactionSeverity | ''>('')
  const [notes, setNotes] = useState('')

  const suggestions = useMemo(() => filterAnswers(ALLERGEN_ANSWERS, query, 12), [query])
  const selected = getAllergen(selectedCode)

  const searchId = useId()
  return (
    <form
      className="flex max-w-2xl flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (!selectedCode) return
        void onSubmit({
          allergenCode: selectedCode,
          customLabel: selectedCode === 'AUTRE' ? customLabel : undefined,
          reaction: reaction.trim() ? reaction.trim() : undefined,
          reactionSeverity: severity || undefined,
          notes: notes.trim() ? notes.trim() : undefined,
        })
      }}
    >
      <div className="flex flex-col gap-2">
        <label htmlFor={searchId} className={FIELD_LABEL_CLASS}>
          {S.allergy.allergenLabel}
        </label>
        <input
          id={searchId}
          type="search"
          value={selected ? selected.frLabel : query}
          onChange={(e) => {
            setQuery(e.target.value)
            setSelectedCode('')
          }}
          placeholder={S.allergy.searchPlaceholder}
          className={FIELD_CLASS}
        />
        {!selectedCode && suggestions.length > 0 ? (
          <ul className="flex max-h-48 flex-col overflow-auto rounded-md bg-fill p-1">
            {suggestions.map((a) => (
              <li key={a.code}>
                <button
                  type="button"
                  className="w-full rounded-sm px-3 py-2 text-left text-sm text-ink transition-colors hover:bg-fill-strong"
                  onClick={() => {
                    setSelectedCode(a.code)
                    setQuery('')
                  }}
                >
                  {conceptLabel(a)}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {selectedCode === 'AUTRE' ? (
        <label className="flex flex-col gap-2">
          <span className={FIELD_LABEL_CLASS}>{S.allergy.customLabel}</span>
          <input
            value={customLabel}
            onChange={(e) => setCustomLabel(e.target.value)}
            className={FIELD_CLASS}
            required
          />
        </label>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-2">
          <span className={FIELD_LABEL_CLASS}>{S.allergy.reactionLabel}</span>
          <input
            value={reaction}
            onChange={(e) => setReaction(e.target.value)}
            placeholder={S.allergy.reactionPlaceholder}
            className={FIELD_CLASS}
          />
        </label>
        <label className="flex flex-col gap-2">
          <span className={FIELD_LABEL_CLASS}>{S.allergy.severityLabel}</span>
          <select
            value={severity}
            onChange={(e) => setSeverity(e.target.value as AllergyReactionSeverity | '')}
            className={FIELD_CLASS}
          >
            <option value="">{S.allergy.severityUnset}</option>
            <option value="mild">{S.allergy.severityMild}</option>
            <option value="moderate">{S.allergy.severityModerate}</option>
            <option value="severe">{S.allergy.severitySevere}</option>
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>{S.allergy.notesLabel}</span>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} className={FIELD_CLASS} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isDisabled={busy || !selectedCode}>
          {S.allergy.saveBtn}
        </Button>
        {selectedCode ? (
          <Button
            variant="quiet"
            onPress={() => {
              setSelectedCode('')
              setQuery('')
            }}
          >
            <X size={16} aria-hidden /> {S.common.clear}
          </Button>
        ) : null}
      </div>
    </form>
  )
}
