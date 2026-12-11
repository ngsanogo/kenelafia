import { S } from '@/i18n'
import { formatDayLong, formatDayNumber, formatWeekdayShort } from './agendaFormat'

/**
 * The week as one line of days, each with its load, so the free afternoons show before a day is
 * opened. The chosen day is ink; today carries a dot. A day button's name says the day and its
 * count in words, for a screen reader.
 */
export function WeekStrip({
  days,
  selectedDay,
  today,
  counts,
  label,
  onPick,
}: {
  days: readonly string[]
  selectedDay: string
  today: string
  counts: ReadonlyMap<string, number>
  label: string
  onPick: (day: string) => void
}) {
  return (
    // One line on every screen: a phone scrolls it sideways rather than breaking the week in two.
    <div
      role="group"
      aria-label={label}
      className="-mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:px-0"
    >
      {days.map((day) => {
        const chosen = day === selectedDay
        const n = counts.get(day) ?? 0
        // Caption first in the name (WCAG 2.5.3). A CSS grid of spans concatenates without
        // spaces, so axe rejects a spaced label — <br> keeps the visible words spaced.
        const caption = `${formatWeekdayShort(day)} ${formatDayNumber(day)} ${S.agenda.dayCount(n)}`
        return (
          <button
            key={day}
            type="button"
            aria-pressed={chosen}
            aria-label={`${caption}. ${S.agenda.dayCountLabel(formatDayLong(day), n)}`}
            onClick={() => onPick(day)}
            className={`relative min-w-16 shrink-0 rounded-md px-3 py-2 text-left transition-colors ${
              chosen ? 'bg-ink text-page' : 'text-ink hover:bg-fill'
            }`}
          >
            <span className={`text-xs ${chosen ? '' : 'text-muted'}`}>{formatWeekdayShort(day)}</span>
            <br />
            <span className="text-base font-semibold tabular-nums">{formatDayNumber(day)}</span>
            <br />
            <span className={`text-xs tabular-nums ${chosen ? '' : 'text-muted'}`}>
              {S.agenda.dayCount(n)}
            </span>
            {day === today ? (
              <span aria-hidden className="absolute top-2 right-2 size-1 rounded-full bg-current" />
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
