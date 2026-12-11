import { Play, UserCheck, XCircle, UserX, Repeat } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { Appointment } from '@kenelafia/domain/entities'
import { appointmentTypeLabel } from './appointmentLabels'

/**
 * The acts an open appointment offers on the chart, under the line that says what it is. Each act
 * shows only when its handler is given: the caller decides what this person may do and what the
 * moment allows (`appointmentActs` in the domain), this component only lays the buttons out.
 */
export function AppointmentActions({
  appointment,
  compact = false,
  onCheckIn,
  onStart,
  onCancel,
  onNoShow,
}: {
  appointment: Appointment
  compact?: boolean
  onCheckIn?: () => void
  onStart?: () => void
  onCancel?: () => void
  onNoShow?: () => void
}) {
  const typeLabel = appointmentTypeLabel(appointment.appointmentType)
  const active = appointment.status === 'booked' || appointment.status === 'checked-in'

  return (
    <div className={`flex flex-wrap items-center gap-2 ${compact ? '' : 'mt-2'}`}>
      {typeLabel ? (
        <span className="inline-flex items-center rounded-full bg-fill px-2 py-1 text-xs text-muted">
          {typeLabel}
        </span>
      ) : null}
      {appointment.seriesId ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-fill px-2 py-1 text-xs text-ink">
          <Repeat size={12} aria-hidden /> {S.appointment.recurringBadge}
        </span>
      ) : null}
      {onCheckIn && appointment.status === 'booked' ? (
        <Button variant="secondary" className="px-2 py-1 text-xs" onPress={onCheckIn}>
          <UserCheck size={14} aria-hidden /> {S.appointment.checkIn}
        </Button>
      ) : null}
      {active && onStart ? (
        <Button className="px-2 py-1 text-xs" onPress={onStart}>
          <Play size={14} aria-hidden /> {S.appointment.startVisit}
        </Button>
      ) : null}
      {active && onNoShow ? (
        <Button variant="secondary" className="px-2 py-1 text-xs text-warn" onPress={onNoShow}>
          <UserX size={14} aria-hidden /> {S.appointment.markNoShow}
        </Button>
      ) : null}
      {active && onCancel ? (
        <Button variant="secondary" className="px-2 py-1 text-xs text-alert" onPress={onCancel}>
          <XCircle size={14} aria-hidden /> {S.appointment.cancel}
        </Button>
      ) : null}
    </div>
  )
}
