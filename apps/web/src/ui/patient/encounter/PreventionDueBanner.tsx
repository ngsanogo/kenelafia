import { CalendarClock } from 'lucide-react'
import { S, fmt } from '@/i18n'
import { preventionDueSuggestions } from '@/clinical/doseSchedule'
import { formatDayLong } from '@/ui/agenda/agendaFormat'
import { StatusNote } from './StatusNote'

/**
 * Next prevention-dose dates implied by the doses recorded this visit (VAT, TPI-SP, iron-folate,
 * deworming). Writes nothing; surfaces `nextDoseDue` from the interval rules.
 * `visitDateIso` is the anchor every interval counts from — the date of the dose given today.
 * A reminder, not an alert: a quiet note.
 */
export function PreventionDueBanner({
  values,
  visitDateIso,
}: {
  values: Readonly<Record<string, unknown>>
  visitDateIso: string
}) {
  const due = preventionDueSuggestions(values, visitDateIso)
  return (
    <StatusNote
      title={S.encounter.preventionDueTitle}
      lines={due.map((d) => ({
        key: d.conceptCode,
        level: 'info',
        icon: <CalendarClock size={16} aria-hidden />,
        text: fmt(S.encounter.preventionDueLine, {
          scheme: d.frLabel,
          date: formatDayLong(d.dueDate),
        }),
      }))}
    />
  )
}
