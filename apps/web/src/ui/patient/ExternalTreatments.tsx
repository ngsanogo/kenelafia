import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CircleCheck, Plus } from 'lucide-react'
import { Button, FIELD_CLASS, FIELD_LABEL_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { MedicationStatement, MedicationStatementSource } from '@kenelafia/domain/entities'
import { searchMedications, type MedicationCatalogItem } from '@kenelafia/domain/prescriptionCatalog'
import {
  closeMedicationStatement,
  listActivePatientMedicationStatements,
  recordMedicationStatement,
  MedicationStatementAlreadyActiveError,
  MedicationStatementLabelRequiredError,
} from '@/repo/medicationStatements'
import { catalogMedicationLabel } from '@/ui/pharmacy/medicationText'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { userFacingError } from '@/ui/common/errorMessage'
import { useLoadable } from '@/ui/common/useLoadable'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { ROW_ACTION_CLASS } from './registerParts'

const SOURCES: readonly MedicationStatementSource[] = [
  'self-medication',
  'traditional',
  'other-prescriber',
]

/** The source words read inside a sentence; alone, as an option or a line, they take a capital. */
function capitalised(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1)
}

/**
 * What the patient takes outside this facility's prescriptions, under the current treatments of
 * the summary: listed, recorded and taken off the list here. The prescription checks and the
 * reconciliation read the same list.
 */
export function ExternalTreatments({
  rt,
  session,
  patientId,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
}) {
  const load = useCallback(
    () => listActivePatientMedicationStatements(rt.db, rt.repos, patientId),
    [rt, patientId],
  )
  const { data: rows, loadError, reload } = useLoadable(load)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canWrite = sessionCan(session, 'clinical:write')

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      await action()
      await reload()
      return true
    } catch (e) {
      if (e instanceof MedicationStatementLabelRequiredError) setError(S.summary.externalLabelRequired)
      else if (e instanceof MedicationStatementAlreadyActiveError) {
        setError(S.summary.externalAlreadyActive)
      } else setError(userFacingError(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  function close(row: MedicationStatement, status: 'stopped' | 'entered-in-error') {
    void run(() => closeMedicationStatement(rt.db, rt.repos, row.id, status, session.ctx))
  }

  return (
    <div className="mt-2 flex flex-col gap-1">
      <h4 className="text-sm font-medium text-muted">{S.summary.externalTitle}</h4>
      {rows == null ? (
        loadError ? (
          <p role="alert" className="text-sm text-alert">
            {S.summary.readFailed}
          </p>
        ) : (
          <ListSkeleton rows={1} />
        )
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{S.summary.externalNone}</p>
      ) : (
        <ul aria-label={S.summary.externalTitle} className="flex flex-col gap-2 text-sm">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-col">
              <span className="text-ink">
                <span className="font-semibold">{row.label}</span>
                {row.dosage ? <span className="text-muted"> — {row.dosage}</span> : null}
              </span>
              <span className="text-xs text-muted">
                {capitalised(S.summary.externalSources[row.source])}
                {row.sourceDetail ? ` · ${row.sourceDetail}` : ''} ·{' '}
                {fmt(S.summary.recordedOn, { date: formatRecordedDate(row.recordedAt) })}
              </span>
              {canWrite ? (
                <span className="flex flex-wrap gap-x-3">
                  <Button
                    variant="quiet"
                    className={ROW_ACTION_CLASS}
                    isDisabled={busy}
                    onPress={() => close(row, 'stopped')}
                    aria-label={fmt(S.summary.externalStopFor, { label: row.label })}
                  >
                    {S.summary.externalStop}
                  </Button>
                  <Button
                    variant="quiet"
                    className={ROW_ACTION_CLASS}
                    isDisabled={busy}
                    onPress={() => close(row, 'entered-in-error')}
                    aria-label={fmt(S.summary.externalEnteredInErrorFor, { label: row.label })}
                  >
                    {S.summary.externalEnteredInError}
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className="text-sm text-alert">
          {error}
        </p>
      ) : null}
      {canWrite && rows != null ? (
        adding ? (
          <ExternalTreatmentForm
            busy={busy}
            onCancel={() => {
              setAdding(false)
              setError(null)
            }}
            onSubmit={async (input) => {
              const saved = await run(() =>
                recordMedicationStatement(rt.db, rt.repos, { patientId, ...input }, session.ctx),
              )
              if (saved) setAdding(false)
            }}
          />
        ) : (
          <Button
            variant="quiet"
            className="self-start"
            isDisabled={busy}
            onPress={() => {
              setError(null)
              setAdding(true)
            }}
          >
            <Plus size={16} aria-hidden /> {S.summary.externalAdd}
          </Button>
        )
      ) : null}
    </div>
  )
}

function ExternalTreatmentForm({
  busy,
  onSubmit,
  onCancel,
}: {
  busy: boolean
  onSubmit: (input: {
    source: MedicationStatementSource
    label: string
    code?: string
    dci?: string
    dosage?: string
    sourceDetail?: string
  }) => Promise<void>
  onCancel: () => void
}) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<MedicationCatalogItem | null>(null)
  const [source, setSource] = useState<MedicationStatementSource>('self-medication')
  const [detail, setDetail] = useState('')
  const [dosage, setDosage] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    nameRef.current?.focus()
  }, [])
  const matches = useMemo(
    () => (picked == null && query.trim().length >= 2 ? searchMedications(query, 5) : []),
    [picked, query],
  )

  return (
    <form
      className="flex flex-col gap-3 pt-1"
      onSubmit={(e) => {
        e.preventDefault()
        void onSubmit({
          source,
          label: picked ? catalogMedicationLabel(picked) : query,
          code: picked?.code,
          dci: picked?.dci,
          dosage,
          sourceDetail: detail,
        })
      }}
    >
      <label className="flex flex-col gap-1">
        <span className={FIELD_LABEL_CLASS}>{S.summary.externalName}</span>
        <input
          ref={nameRef}
          type="search"
          value={picked ? catalogMedicationLabel(picked) : query}
          onChange={(e) => {
            setQuery(e.target.value)
            setPicked(null)
          }}
          placeholder={S.summary.externalNamePlaceholder}
          className={FIELD_CLASS}
        />
      </label>
      {matches.length > 0 ? (
        <ul className="flex flex-col rounded-md bg-fill p-1">
          {matches.map((m) => (
            <li key={m.code}>
              <button
                type="button"
                className="w-full rounded-sm px-3 py-2 text-left text-sm text-ink transition-colors hover:bg-fill-strong"
                onClick={() => setPicked(m)}
              >
                {catalogMedicationLabel(m)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {picked ? (
        <p className="flex items-center gap-1 text-xs text-ok">
          <CircleCheck size={14} aria-hidden /> {S.summary.externalRecognised}
        </p>
      ) : (
        <p className="text-xs text-muted">{S.summary.externalCatalogHint}</p>
      )}
      <label className="flex flex-col gap-1">
        <span className={FIELD_LABEL_CLASS}>{S.summary.externalSource}</span>
        <select
          value={source}
          onChange={(e) => setSource(e.target.value as MedicationStatementSource)}
          className={FIELD_CLASS}
        >
          {SOURCES.map((s) => (
            <option key={s} value={s}>
              {capitalised(S.summary.externalSources[s])}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className={FIELD_LABEL_CLASS}>{S.summary.externalSourceDetail}</span>
        <input
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder={S.summary.externalSourceDetailPlaceholder}
          className={FIELD_CLASS}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className={FIELD_LABEL_CLASS}>{S.summary.externalDosage}</span>
        <input
          value={dosage}
          onChange={(e) => setDosage(e.target.value)}
          placeholder={S.summary.externalDosagePlaceholder}
          className={FIELD_CLASS}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" isDisabled={busy}>
          {S.common.save}
        </Button>
        <Button variant="quiet" onPress={onCancel} isDisabled={busy}>
          {S.common.cancel}
        </Button>
      </div>
    </form>
  )
}
