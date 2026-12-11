import { useState } from 'react'
import { CheckCheck, Eye } from 'lucide-react'
import type { ImagingOrder } from '@kenelafia/domain/entities'
import { Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { imagingReportAwaitsReading } from '@/repo/imaging'
import { userFacingError } from '@/ui/common/errorMessage'

/**
 * Under a signed imaging report: who read it and when, or that it is not read yet, with the button
 * that records the reading. Says nothing under a report its own prescriber signed.
 */
export function ImagingReading({
  order,
  onAcknowledge,
}: {
  order: ImagingOrder
  /** Absent for someone who may not record a reading (`imaging:write`). */
  onAcknowledge?: (order: ImagingOrder) => Promise<void>
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sig = order.reportSignature
  if (order.status !== 'reported' || !sig) return null

  const ack = order.reportAcknowledgement
  if (ack && ack.contentHash === sig.contentHash) {
    return (
      <p className="flex items-start gap-1 text-sm text-muted">
        <span className="flex h-5 shrink-0 items-center">
          <CheckCheck size={16} aria-hidden />
        </span>{' '}
        {fmt(S.imaging.toRead.acknowledged, { name: ack.userName, date: formatRecordedDay(ack.at) })}
      </p>
    )
  }
  if (!imagingReportAwaitsReading(order)) return null

  async function acknowledge() {
    if (!onAcknowledge) return
    setPending(true)
    setError(null)
    try {
      await onAcknowledge(order)
    } catch (err) {
      setError(userFacingError(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-1 text-sm font-semibold text-ink">
          <Eye size={16} aria-hidden />
          {S.imaging.toRead.awaiting}
        </span>
        {onAcknowledge ? (
          <Button onPress={() => void acknowledge()} isDisabled={pending}>
            <CheckCheck size={16} aria-hidden />
            {S.imaging.toRead.acknowledge}
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
