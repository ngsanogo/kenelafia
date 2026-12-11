import type { ComponentProps } from 'react'
import { Sheet } from '@/ui/common/primitives'
import { AppointmentDetail } from './AppointmentDetail'
import { formatDayLong } from './agendaFormat'

/**
 * The appointment detail in a slide-over, where the screen is too narrow to show it beside the
 * register (phones, small tablets) and for a block picked on the week grid.
 */
export function AppointmentDetailSheet({
  onClose,
  ...detail
}: ComponentProps<typeof AppointmentDetail> & { onClose: () => void }) {
  return (
    <Sheet
      onClose={onClose}
      title={
        <span className="first-letter:uppercase">
          {formatDayLong(detail.appointment.scheduledStart.slice(0, 10))}
        </span>
      }
    >
      <AppointmentDetail {...detail} />
    </Sheet>
  )
}
