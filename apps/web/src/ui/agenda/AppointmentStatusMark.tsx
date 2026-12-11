import { CircleCheck, CircleDashed, CircleSlash, CircleX, DoorOpen, type LucideIcon } from 'lucide-react'
import type { Appointment } from '@kenelafia/domain/entities'
import { S } from '@/i18n'
import { appointmentStatusLabel } from '@/ui/appointment/appointmentLabels'
import { formatTime } from './agendaFormat'

const ICON: Record<Appointment['status'], LucideIcon> = {
  booked: CircleDashed,
  'checked-in': DoorOpen,
  completed: CircleCheck,
  'no-show': CircleSlash,
  cancelled: CircleX,
}

/** The tone repeats the word: who is waiting is ink and bold, an absence is the warn ink. */
const TONE: Record<Appointment['status'], string> = {
  booked: 'text-muted',
  'checked-in': 'font-semibold text-ink',
  completed: 'text-muted',
  'no-show': 'text-warn',
  cancelled: 'text-muted',
}

/**
 * An appointment's status as an icon and a word — never a colour alone. A checked-in patient also
 * says when they arrived, which is what the desk and the clinician look for.
 */
export function AppointmentStatusMark({ appointment }: { appointment: Appointment }) {
  const Icon = ICON[appointment.status]
  const label =
    appointment.status === 'checked-in' && appointment.checkedInAt
      ? S.agenda.checkedInAt(formatTime(appointment.checkedInAt))
      : appointmentStatusLabel(appointment.status)
  return (
    // Inline, not flex: the word keeps the text baseline of the row it sits in.
    <span className={`whitespace-nowrap ${TONE[appointment.status]}`}>
      <Icon size={16} aria-hidden className="mr-1 inline align-text-bottom" />
      {label}
    </span>
  )
}
