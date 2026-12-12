import { useCallback, useState, type FormEvent } from 'react'
import {
  Button,
  Card,
  Field,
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
import { PARTOGRAM_CONCEPTS } from '@/clinical/partogramContent'
import { conceptLabel, conceptShortLabel } from '@/clinical/conceptNames'
import { getAnswer, getValueSet } from '@/clinical/registry'
import { measureText } from '@/clinical/measureText'
import { nowLocalDateTimeIso } from '@/core/clock'
import { formatRecordedDateTime } from '@/ui/agenda/agendaFormat'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { userFacingError } from '@/ui/common/errorMessage'
import {
  EmptyPartogramEntryError,
  groupPartogramEntries,
  listPartogramObservations,
  recordPartogramEntry,
} from '@/repo/partogram'
import { useMinuteTick } from '@/ui/common/useMinuteTick'
import { DoneNote } from '@/ui/patient/registerParts'
import { formatLaborDuration } from './deliveryLabels'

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

  const [when, setWhen] = useState(nowDatetimeLocal)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nowAt = useMinuteTick()
  const runningElapsed =
    current.status === 'in-labor' ? formatLaborDuration(current.laborOnsetAt, nowAt) : undefined

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!canWrite) return
    setBusy(true)
    setError(null)
    try {
      const values: { conceptCode: string; value: ObservationValue }[] = []
      for (const concept of PARTOGRAM_CONCEPTS) {
        const raw = draft[concept.code]?.trim() ?? ''
        if (!raw) continue
        if (concept.valueType === 'integer') {
          const n = Number(raw)
          if (!Number.isFinite(n)) continue
          values.push({ conceptCode: concept.code, value: n })
        } else {
          values.push({ conceptCode: concept.code, value: raw })
        }
      }
      const { delivery: next } = await recordPartogramEntry(
        rt.db,
        rt.repos,
        {
          deliveryId: current.id,
          effectiveDateTime: datetimeLocalToStamp(when),
          values,
        },
        session.ctx,
      )
      setCurrent(next)
      setDraft({})
      setWhen(nowDatetimeLocal())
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

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (observations == null) return <ListSkeleton rows={4} />

  const rows = groupPartogramEntries(observations)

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
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.effectiveDateTime} className={TR_CLASS}>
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
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>

      {canWrite ? (
        <Card title={S.delivery.partogramAdd}>
          <form onSubmit={(e) => void submit(e)} className="flex max-w-3xl flex-col gap-4">
            <Field
              label={S.delivery.partogramWhen}
              type="datetime-local"
              value={when}
              onChange={setWhen}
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
                      onChange={(k) =>
                        setDraft((d) => ({ ...d, [concept.code]: k === '' ? '' : String(k) }))
                      }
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
                return (
                  <NumberInput
                    key={concept.code}
                    label={conceptLabel(concept)}
                    description={concept.unit}
                    value={draft[concept.code] ? Number(draft[concept.code]) : Number.NaN}
                    onChange={(n) =>
                      setDraft((d) => ({
                        ...d,
                        [concept.code]: Number.isFinite(n) ? String(n) : '',
                      }))
                    }
                  />
                )
              })}
            </div>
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
