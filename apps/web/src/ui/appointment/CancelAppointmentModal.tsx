import { useState } from 'react'
import { Button, ModalShell } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { Appointment } from '@kenelafia/domain/entities'

/**
 * Styled appointment-cancellation dialog — SSOT shared by the agenda and the patient chart. Captures
 * the cancellation reason, for absenteeism analysis, and, for a slot that belongs to a series,
 * offers to cancel the whole series. Not `window.prompt`/`window.confirm`, which are unstyled,
 * blocking and off-system.
 */
export function CancelAppointmentModal({
  appointment,
  onClose,
  onConfirm,
}: {
  appointment: Appointment
  onClose: () => void
  onConfirm: (reason: string, wholeSeries: boolean) => void
}) {
  const [reason, setReason] = useState('')
  const [wholeSeries, setWholeSeries] = useState(false)
  const isSeries = Boolean(appointment.seriesId?.trim())

  return (
    <ModalShell onClose={onClose} title={S.appointment.cancelTitle} size="sm">
      <div className="flex flex-col gap-4">
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium text-ink">{S.appointment.cancelReasonPrompt}</span>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            placeholder={S.appointment.reasonPlaceholder}
            className="w-full rounded-md border border-edge bg-surface px-3 py-2 text-sm text-ink focus:border-ink"
          />
        </label>
        {isSeries ? (
          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={wholeSeries}
              onChange={(e) => setWholeSeries(e.target.checked)}
              className="h-4 w-4 rounded-sm border-line accent-ink"
            />
            {S.appointment.cancelSeriesOption}
          </label>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={onClose}>
            {S.common.back}
          </Button>
          <Button variant="danger" onPress={() => onConfirm(reason.trim(), wholeSeries)}>
            {S.appointment.cancelConfirm}
          </Button>
        </div>
      </div>
    </ModalShell>
  )
}
