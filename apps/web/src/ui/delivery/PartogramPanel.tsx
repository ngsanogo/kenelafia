import { useCallback, useRef, useState, type FormEvent } from 'react'
import {
  Button,
  Card,
  DateField,
  NumberInput,
  SelectField,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { Delivery, Observation, ObservationValue } from '@kenelafia/domain/entities'
import { PARTOGRAM_CONCEPTS, partogramScale } from '@/clinical/partogramContent'
import { checkPlausibility, plausibilitySaveDecision } from '@/clinical/plausibility'
import { conceptLabel, conceptShortLabel } from '@/clinical/conceptNames'
import { getAnswer, getValueSet } from '@/clinical/registry'
import { measureText } from '@/clinical/measureText'
import { nowLocalDateTimeIso } from '@/core/clock'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { userFacingError } from '@/ui/common/errorMessage'
import { focusUnreadNumber } from '@/ui/common/typedNumber'
import {
  EmptyPartogramEntryError,
  groupPartogramEntries,
  listPartogramObservations,
  recordPartogramEntry,
  withdrawPartogramEntry,
  type PartogramEntryRow,
} from '@/repo/partogram'
import { useMinuteTick } from '@/ui/common/useMinuteTick'
import { DoneNote, ROW_ACTION_CLASS } from '@/ui/patient/registerParts'
import { PlausibilityConfirm, PlausibilityWarnings } from '@/ui/patient/encounter/PlausibilityPanels'
import { formatLaborDuration } from './deliveryLabels'

/** What the form holds, as it will be recorded. */
function draftValues(draft: Record<string, string>): { conceptCode: string; value: ObservationValue }[] {
  return PARTOGRAM_CONCEPTS.flatMap(({ code, valueType }) => {
    const raw = draft[code]?.trim() ?? ''
    return raw ? [{ conceptCode: code, value: valueType === 'integer' ? Number(raw) : raw }] : []
  })
}

/** `datetime-local` value (minute precision) for the workstation's now. */
function nowDatetimeLocal(): string {
  return nowLocalDateTimeIso().slice(0, 16)
}

/** Wall-clock stamp stored on the observation (seconds, no zone — facility convention). */
function datetimeLocalToStamp(local: string): string {
  const trimmed = local.trim()
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) return `${trimmed}:00`
  return trimmed
}

function formatPartogramValue(obs: Observation): string {
  const concept = PARTOGRAM_CONCEPTS.find((c) => c.code === obs.conceptCode)
  if (obs.valueType === 'code' && typeof obs.value === 'string' && concept?.answerSet) {
    const answer = getAnswer(concept.answerSet, obs.value)
    return answer ? conceptLabel(answer) : obs.value
  }
  const unit = obs.unit ? ` ${obs.unit}` : ''
  return `${typeof obs.value === 'number' ? measureText(obs.value) : String(obs.value)}${unit}`
}

/**
 * Partogram for one labour: chronological table + entry form while `in-labor`.
 *
 * Concepts come from `partogramContent` (draft pack, §7 — no alert/action line). Closing the birth
 * leaves the table readable; the form disappears.
 */
export function PartogramPanel({
  rt,
  session,
  delivery,
  patientName,
  onBack,
  onChanged,
}: {
  rt: AppRuntime
  session: Session
  delivery: Delivery
  patientName: string
  onBack: () => void
  /** Called after a successful write so the parent can refresh its delivery list. */
  onChanged?: (delivery: Delivery) => void
}) {
  const [current, setCurrent] = useState(delivery)
  const canWrite = sessionCan(session, 'clinical:write') && current.status === 'in-labor'

  const load = useCallback(() => listPartogramObservations(rt.db, rt.repos, current), [rt, current])
  const { data: observations, loadError, reload } = useLoadable(load)
  useRefreshOnSyncApplied(reload)

  /** Unset while nobody has typed a time: the field then follows the clock, however long the screen stays open. */
  const [typedWhen, setTypedWhen] = useState<string>()
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const confirm = useConfirm()
  const nowAt = useMinuteTick()
  const runningElapsed =
    current.status === 'in-labor' ? formatLaborDuration(current.laborOnsetAt, nowAt) : undefined

  const values = draftValues(draft)
  const plausibility = checkPlausibility(
    Object.fromEntries(values.map(({ conceptCode, value }) => [conceptCode, value])),
  )

  function change(conceptCode: string, value: string) {
    setConfirming(false)
    setDraft((d) => ({ ...d, [conceptCode]: value }))
  }

  async function record(confirmed: boolean) {
    if (!canWrite) return
    setError(null)
    setNotice(null)
    // A value its field refused is not in the draft. The browser stops the form's submit, not the
    // confirmation after a plausibility question: recording then would drop it without a word.
    if (focusUnreadNumber(formRef.current)) return
    if (plausibilitySaveDecision(plausibility, confirmed) !== 'ok') {
      setConfirming(true)
      return
    }
    setConfirming(false)
    setBusy(true)
    try {
      const { delivery: next } = await recordPartogramEntry(
        rt.db,
        rt.repos,
        {
          deliveryId: current.id,
          effectiveDateTime: datetimeLocalToStamp(typedWhen ?? nowDatetimeLocal()),
          values,
        },
        session.ctx,
      )
      setCurrent(next)
      setDraft({})
      setTypedWhen(undefined)
      setNotice(S.delivery.partogramSaved)
      onChanged?.(next)
      await reload()
    } catch (err) {
      setError(
        err instanceof EmptyPartogramEntryError ? S.delivery.partogramNeedValue : userFacingError(err),
      )
    } finally {
      setBusy(false)
    }
  }

  async function withdraw(row: PartogramEntryRow) {
    const time = formatRecordedDateTime(row.effectiveDateTime)
    const values = PARTOGRAM_CONCEPTS.filter((c) => c.code in row.byCode)
      .map((c) => `${conceptShortLabel(c)} ${formatPartogramValue(row.byCode[c.code])}`)
      .join(', ')
    const message = fmt(S.delivery.partogramWithdrawConfirm, { time, values })
    if (!(await confirm({ message, danger: true }))) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await withdrawPartogramEntry(
        rt.db,
        rt.repos,
        { deliveryId: current.id, observationIds: Object.values(row.byCode).map((o) => o.id) },
        session.ctx,
      )
      setNotice(S.delivery.partogramWithdrawn)
    } catch (err) {
      setError(userFacingError(err))
    } finally {
      await reload()
      setBusy(false)
    }
  }

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (observations == null) return <ListSkeleton rows={4} />

  const rows = groupPartogramEntries(observations)
  const now = nowDatetimeLocal()

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold text-ink">
            {fmt(S.delivery.partogramFor, { name: patientName })}
          </h2>
          <p className="text-sm text-muted">{S.delivery.partogramHint}</p>
          {runningElapsed ? (
            <p className="text-sm tabular-nums text-muted">
              {fmt(S.delivery.partogramLaborElapsed, { duration: runningElapsed })}
            </p>
          ) : null}
        </div>
        <Button variant="secondary" onPress={onBack}>
          {S.common.back}
        </Button>
      </div>

      {notice ? <DoneNote>{notice}</DoneNote> : null}
      {!canWrite && current.status === 'completed' ? (
        <p className="text-sm text-muted">{S.delivery.partogramReadOnly}</p>
      ) : null}

      <Card title={S.delivery.partogram} bodyClassName="flex flex-col gap-4">
        {rows.length === 0 ? (
          <p className="text-sm text-muted">{S.delivery.partogramEmpty}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table caption={S.delivery.partogram} captionHidden>
              <thead>
                <tr>
                  <th className={TH_CLASS}>{S.delivery.partogramColTime}</th>
                  <th className={TH_CLASS}>{S.delivery.partogramColElapsed}</th>
                  {PARTOGRAM_CONCEPTS.map((c) => (
                    <th key={c.code} className={TH_CLASS}>
                      {conceptShortLabel(c)}
                    </th>
                  ))}
                  {canWrite ? (
                    <th className={TH_CLASS}>
                      <span className="sr-only">{S.common.actions}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={`${row.effectiveDateTime}-${i}`} className={TR_CLASS}>
                    <td className={`${TD_CLASS} whitespace-nowrap tabular-nums`}>
                      {formatRecordedDateTime(row.effectiveDateTime)}
                    </td>
                    <td className={`${TD_CLASS} whitespace-nowrap tabular-nums`}>
                      {formatLaborDuration(current.laborOnsetAt, row.effectiveDateTime) ?? '—'}
                    </td>
                    {PARTOGRAM_CONCEPTS.map((c) => {
                      const obs = row.byCode[c.code]
                      return (
                        <td key={c.code} className={`${TD_CLASS} tabular-nums`}>
                          {obs ? formatPartogramValue(obs) : '—'}
                        </td>
                      )
                    })}
                    {canWrite ? (
                      <td className={TD_CLASS}>
                        <Button
                          variant="quiet"
                          className={ROW_ACTION_CLASS}
                          isDisabled={busy}
                          onPress={() => void withdraw(row)}
                          aria-label={fmt(S.delivery.partogramWithdrawFor, {
                            time: formatRecordedDateTime(row.effectiveDateTime),
                          })}
                        >
                          {S.delivery.partogramWithdraw}
                        </Button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>

      {canWrite ? (
        <Card title={S.delivery.partogramAdd}>
          <form
            ref={formRef}
            onSubmit={(e: FormEvent) => {
              e.preventDefault()
              void record(false)
            }}
            className="flex max-w-3xl flex-col gap-4"
          >
            <DateField
              label={S.delivery.partogramWhen}
              withTime
              value={typedWhen ?? now}
              max={now}
              onChange={setTypedWhen}
              isRequired
            />
            <div className="grid gap-4 sm:grid-cols-2">
              {PARTOGRAM_CONCEPTS.map((concept) => {
                if (concept.valueType === 'code' && concept.answerSet) {
                  const vs = getValueSet(concept.answerSet)
                  return (
                    <SelectField
                      key={concept.code}
                      label={conceptLabel(concept)}
                      selectedKey={draft[concept.code] ?? ''}
                      onChange={(k) => change(concept.code, k)}
                      options={[
                        { key: '', label: S.common.notProvided },
                        ...(vs?.answers.map((a) => ({
                          key: a.code,
                          label: conceptLabel(a),
                        })) ?? []),
                      ]}
                    />
                  )
                }
                const scale = partogramScale(concept.code)
                return (
                  <NumberInput
                    key={concept.code}
                    minValue={scale.min}
                    maxValue={scale.max}
                    label={conceptLabel(concept)}
                    description={concept.unit}
                    value={draft[concept.code] ? Number(draft[concept.code]) : Number.NaN}
                    onChange={(n) => change(concept.code, Number.isFinite(n) ? String(n) : '')}
                  />
                )
              })}
            </div>
            <PlausibilityWarnings items={plausibility} />
            {confirming ? (
              <PlausibilityConfirm
                onConfirm={() => void record(true)}
                onCancel={() => setConfirming(false)}
              />
            ) : null}
            {error ? (
              <p className="text-sm text-alert" role="alert">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" isDisabled={busy}>
                {busy ? S.common.loading : S.delivery.partogramAdd}
              </Button>
              <Button type="button" variant="quiet" onPress={onBack} isDisabled={busy}>
                {S.delivery.cancel}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  )
}
