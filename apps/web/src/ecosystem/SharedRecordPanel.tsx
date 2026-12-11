import { useCallback, useEffect, useState } from 'react'
import { CHART_ACCESS_REQUEST_REASON_MAX, type SharedRecord } from '@kenelafia/api-contract'
import { AlertTriangle } from 'lucide-react'
import { Alert, Button, Card, Field } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { ChartFactList } from './ChartFactList'

/**
 * Other establishments' facts granted to this clinician; otherwise ask (patient answers on `/pro/compte`).
 */
export function SharedRecordPanel({
  load,
  ask,
}: {
  load: () => Promise<SharedRecord>
  /** Absent when the screen cannot ask; offline session fails with the offline sentence. */
  ask?: (reason: string) => Promise<unknown>
}) {
  const [record, setRecord] = useState<SharedRecord | null>(null)
  const [offline, setOffline] = useState(false)
  const [asking, setAsking] = useState(false)
  const [askFailed, setAskFailed] = useState(false)
  const [reason, setReason] = useState('')

  const refresh = useCallback(() => {
    let cancelled = false
    setRecord(null)
    setOffline(false)
    void load()
      .then((body) => {
        if (!cancelled) setRecord(body)
      })
      .catch(() => {
        if (!cancelled) setOffline(true)
      })
    return () => {
      cancelled = true
    }
  }, [load])

  useEffect(() => refresh(), [refresh])

  async function sendRequest(): Promise<void> {
    if (!ask) return
    setAsking(true)
    setAskFailed(false)
    try {
      await ask(reason.trim())
      setReason('')
      refresh()
    } catch {
      setAskFailed(true)
    } finally {
      setAsking(false)
    }
  }

  const message = offline
    ? S.ecosystem.sharedOffline
    : !record
      ? null
      : !record.clinicianLinked
        ? S.ecosystem.sharedUnlinkedClinician
        : !record.patientLinked
          ? S.ecosystem.sharedUnlinkedPatient
          : record.establishments.length === 0
            ? S.ecosystem.sharedEmpty
            : null

  const canAsk = Boolean(ask) && record?.clinicianLinked === true && record.patientLinked
  const pending = record?.request?.status === 'pending'
  const requestNote = !record?.request
    ? null
    : record.request.status === 'pending'
      ? fmt(S.ecosystem.sharedAskPending, { date: formatRecordedDate(record.request.at) })
      : record.request.status === 'declined'
        ? fmt(S.ecosystem.sharedAskDeclined, { date: formatRecordedDate(record.request.at) })
        : null

  return (
    <Card
      title={S.ecosystem.sharedTitle}
      description={S.ecosystem.sharedHint}
      bodyClassName="flex flex-col gap-4 text-sm"
    >
      {message ? <p className="text-muted">{message}</p> : null}
      {record && record.establishments.length > 0 ? (
        <ChartFactList establishments={record.establishments} showSensitive={false} />
      ) : null}
      {canAsk ? (
        <div className="flex flex-col gap-3">
          {requestNote ? <p className="text-ink">{requestNote}</p> : null}
          {askFailed ? (
            <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
              {S.ecosystem.sharedOffline}
            </Alert>
          ) : null}
          {pending ? null : (
            <>
              <p className="text-muted">{S.ecosystem.sharedAskHint}</p>
              {/* The contract's cap, enforced as the clinician types: past it, the server refuses
                  the request, and a motive cut short in silence would no longer say what was meant. */}
              <Field
                label={S.ecosystem.sharedAskReason}
                value={reason}
                onChange={setReason}
                maxLength={CHART_ACCESS_REQUEST_REASON_MAX}
                placeholder={S.ecosystem.sharedAskReasonPlaceholder}
                description={fmt(S.ecosystem.sharedAskReasonCount, {
                  n: reason.length,
                  max: CHART_ACCESS_REQUEST_REASON_MAX,
                })}
              />
              <Button className="self-start" isDisabled={asking} onPress={() => void sendRequest()}>
                {S.ecosystem.sharedAsk}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </Card>
  )
}
