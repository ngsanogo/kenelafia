import { useCallback, useMemo, useState } from 'react'
import { Plus, Stethoscope, X } from 'lucide-react'
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
  Button,
  Card,
  Table,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { userFacingError } from '@/ui/common/errorMessage'
import { QueueBody } from '@/ui/common/QueueBody'
import { useLoadable } from '@/ui/common/useLoadable'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { ProcedureCategory, ProcedureLaterality } from '@kenelafia/domain/entities'
import { PROCEDURE_CATALOG, searchProcedures } from '@/clinical/procedureCatalog'
import { listPatientProcedures, recordProcedure, tariffCodeFor } from '@/repo/procedures'
import { clearableText } from '@/core/clearableField'

const CATEGORY_LABEL: Record<ProcedureCategory, string> = {
  nursing: S.procedures.categoryNursing,
  'minor-surgery': S.procedures.categoryMinorSurgery,
  surgery: S.procedures.categorySurgery,
  obstetric: S.procedures.categoryObstetric,
  diagnostic: S.procedures.categoryDiagnostic,
  emergency: S.procedures.categoryEmergency,
  other: S.procedures.categoryOther,
}

const LATERALITY_LABEL: Record<ProcedureLaterality, string> = {
  left: S.procedures.lateralityLeft,
  right: S.procedures.lateralityRight,
  bilateral: S.procedures.lateralityBilateral,
}

/**
 * Performed acts on the patient chart.
 *
 * The act is a clinical fact, recorded whether or not it is billed; the panel only shows the tariff
 * the catalogue attaches, because issuing an invoice stays an explicit cashier action.
 */
export function PatientProceduresPanel({
  rt,
  session,
  patientId,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
}) {
  // `null` = still reading, `[]` = genuinely nothing recorded, same as the immunizations and reports
  // queues: "no act recorded" is a clinical statement, and the panel must not make it while it is
  // still reading the chart.
  const loadProcedures = useCallback(
    () => listPatientProcedures(rt.db, rt.repos, patientId),
    [rt, patientId],
  )
  const { data: items, loadError, reload } = useLoadable(loadProcedures)
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedCode, setSelectedCode] = useState('')
  const [bodySite, setBodySite] = useState('')
  const [laterality, setLaterality] = useState<'' | ProcedureLaterality>('')
  const [outcome, setOutcome] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const canWrite = sessionCan(session, 'clinical:write')

  // Whole catalogue when the box is empty: the commonest acts must be reachable without typing.
  const matches = useMemo(() => searchProcedures(query).slice(0, 12), [query])
  const selected = useMemo(() => PROCEDURE_CATALOG.find((p) => p.code === selectedCode), [selectedCode])

  function resetForm() {
    setAdding(false)
    setQuery('')
    setSelectedCode('')
    setBodySite('')
    setLaterality('')
    setOutcome('')
    setNotes('')
    setError('')
  }

  async function save() {
    if (!selectedCode) {
      setError(S.procedures.unknownAct)
      return
    }
    setSaving(true)
    try {
      await recordProcedure(
        rt.db,
        rt.repos,
        {
          patientId,
          code: selectedCode,
          bodySite: bodySite.trim() || undefined,
          laterality: laterality === '' ? undefined : laterality,
          outcome: outcome.trim() || undefined,
          notes: clearableText(notes, undefined),
        },
        session.ctx,
      )
      resetForm()
      await reload()
    } catch (e) {
      setError(userFacingError(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card
      title={S.procedures.panelTitle}
      icon={<Stethoscope size={16} />}
      description={S.procedures.panelHint}
      action={
        canWrite && !adding ? (
          <Button variant="secondary" onPress={() => setAdding(true)}>
            <Plus size={16} aria-hidden /> {S.procedures.addBtn}
          </Button>
        ) : null
      }
      bodyClassName="flex flex-col gap-4"
    >
      {adding ? (
        <div className="flex max-w-2xl flex-col gap-4">
          <div className="flex flex-col gap-2">
            <label className={FIELD_LABEL_CLASS} htmlFor="procedure-search">
              {S.procedures.actLabel}
            </label>
            <input
              id="procedure-search"
              className={FIELD_CLASS}
              placeholder={S.procedures.searchPlaceholder}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setSelectedCode('')
              }}
            />
            {!selectedCode ? (
              <ul className="flex max-h-48 flex-col overflow-y-auto rounded-md bg-fill p-1">
                {matches.map((m) => (
                  <li key={m.code}>
                    <button
                      type="button"
                      className="w-full rounded-sm px-3 py-2 text-left text-sm text-ink transition-colors hover:bg-fill-strong"
                      onClick={() => {
                        setSelectedCode(m.code)
                        setQuery(m.label)
                      }}
                    >
                      {m.label} <span className="text-muted">— {CATEGORY_LABEL[m.category]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {selected ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <label className={FIELD_LABEL_CLASS} htmlFor="procedure-body-site">
                    {S.procedures.bodySiteLabel}
                  </label>
                  <input
                    id="procedure-body-site"
                    className={FIELD_CLASS}
                    placeholder={S.procedures.bodySitePlaceholder}
                    value={bodySite}
                    onChange={(e) => setBodySite(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <label className={FIELD_LABEL_CLASS} htmlFor="procedure-laterality">
                    {S.procedures.lateralityLabel}
                  </label>
                  <select
                    id="procedure-laterality"
                    className={FIELD_CLASS}
                    value={laterality}
                    onChange={(e) => setLaterality(e.target.value as '' | ProcedureLaterality)}
                  >
                    <option value="">{S.procedures.lateralityNone}</option>
                    <option value="left">{S.procedures.lateralityLeft}</option>
                    <option value="right">{S.procedures.lateralityRight}</option>
                    <option value="bilateral">{S.procedures.lateralityBilateral}</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <label className={FIELD_LABEL_CLASS} htmlFor="procedure-outcome">
                  {S.procedures.outcomeLabel}
                </label>
                <input
                  id="procedure-outcome"
                  className={FIELD_CLASS}
                  placeholder={S.procedures.outcomePlaceholder}
                  value={outcome}
                  onChange={(e) => setOutcome(e.target.value)}
                />
              </div>

              <div className="flex flex-col gap-2">
                <label className={FIELD_LABEL_CLASS} htmlFor="procedure-notes">
                  {S.procedures.notesLabel}
                </label>
                <input
                  id="procedure-notes"
                  className={FIELD_CLASS}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              {tariffCodeFor({ code: selected.code }) ? (
                <p className="text-sm text-muted">
                  {fmt(S.procedures.tariffHint, {
                    code: tariffCodeFor({ code: selected.code }) ?? '',
                  })}
                </p>
              ) : null}
            </>
          ) : null}

          {error ? (
            <p role="alert" className="text-sm text-alert">
              {error}
            </p>
          ) : null}

          <div className="flex gap-2">
            <Button onPress={() => void save()} isDisabled={!selectedCode || saving}>
              {S.procedures.saveBtn}
            </Button>
            <Button variant="quiet" onPress={resetForm}>
              <X size={16} aria-hidden /> {S.procedures.cancelBtn}
            </Button>
          </div>
        </div>
      ) : null}

      <QueueBody
        loading={items === null}
        loadError={loadError}
        empty={(items ?? []).length === 0}
        emptyMessage={S.procedures.empty}
        skeletonRows={2}
      >
        <Table caption={S.procedures.panelTitle} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.procedures.actLabel}</th>
              <th className={TH_CLASS}>{S.procedures.colDetail}</th>
              <th className={TH_CLASS}>{S.procedures.outcomeLabel}</th>
              <th className={TH_CLASS}>{S.common.columnDate}</th>
            </tr>
          </thead>
          <tbody>
            {(items ?? []).map((p) => (
              <tr key={p.id} className={TR_CLASS}>
                <td className={`${TD_CLASS} font-medium text-ink`}>{p.label}</td>
                <td className={`${TD_CLASS} text-muted`}>
                  {CATEGORY_LABEL[p.category]}
                  {p.bodySite ? ` · ${p.bodySite}` : ''}
                  {p.laterality ? ` (${LATERALITY_LABEL[p.laterality]})` : ''}
                </td>
                <td className={TD_CLASS}>{p.outcome ?? ''}</td>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                  {formatRecordedDate(p.performedAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      </QueueBody>
    </Card>
  )
}
