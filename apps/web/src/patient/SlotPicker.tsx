import { useEffect, useState } from 'react'
import { addIsoDays, type Availability, type AvailableSlot } from '@kenelafia/api-contract'
import { BookingApiError } from './api'
import { errorText } from './errors'
import { clockTime, dayChip, longDay, mondayOf } from './format'
import { P, fmt } from './strings'
import { Notice, QuietButton, SecondaryButton } from './ui'

/** Device calendar date only — availability times come from the facility's clock. */
function deviceToday(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Empty weeks jump to `nextAvailable` in one press instead of paging blank weeks. */
export function SlotPicker({
  load,
  onPick,
  startDay,
}: {
  /** Must be stable across renders or the strip reloads every paint. */
  load: (from: string) => Promise<Availability>
  onPick: (slot: AvailableSlot) => void
  /** Reopen on this day after a slot was taken — not today. */
  startDay?: string
}) {
  const [week, setWeek] = useState(() => mondayOf(startDay ?? deviceToday()))
  const [wanted, setWanted] = useState<string | null>(startDay ?? null)
  const [data, setData] = useState<Availability | null>(null)
  const [day, setDay] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let current = true
    setData(null)
    setError(null)
    load(week)
      .then((answer) => {
        if (!current) return
        setData(answer)
        const open = answer.days.find((d) => d.date === wanted && d.slots.length > 0)
        setDay(open?.date ?? answer.days.find((d) => d.slots.length > 0)?.date ?? null)
      })
      .catch((err: unknown) => {
        if (current) setError(errorText(err instanceof BookingApiError ? err.code : 'failed'))
      })
    return () => {
      current = false
    }
  }, [load, week, wanted, attempt])

  if (error) {
    return (
      <div className="flex flex-col gap-3">
        <Notice tone="error">{error}</Notice>
        <SecondaryButton onClick={() => setAttempt((n) => n + 1)}>{P.retry}</SecondaryButton>
      </div>
    )
  }
  if (!data) return <p className="text-sm text-muted">{P.searching}</p>

  const firstWeek = mondayOf(data.today)
  const nextWeek = addIsoDays(week, 7)
  const slots = data.days.find((d) => d.date === day)?.slots ?? []
  const morning = slots.filter((s) => Number(s.start.slice(11, 13)) < 12)
  const afternoon = slots.filter((s) => Number(s.start.slice(11, 13)) >= 12)
  const weekIsEmpty = data.days.every((d) => d.slots.length === 0)

  const go = (monday: string, target: string | null = null) => {
    setWanted(target)
    setWeek(monday)
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <QuietButton disabled={week <= firstWeek} onClick={() => go(addIsoDays(week, -7))}>
          ‹ {P.previousWeek}
        </QuietButton>
        <QuietButton disabled={nextWeek > data.lastDate} onClick={() => go(nextWeek)}>
          {P.nextWeek} ›
        </QuietButton>
      </div>

      <ul className="grid grid-cols-7 gap-1" aria-label={P.slotQuestion}>
        {data.days.map((d) => {
          const chip = dayChip(d.date)
          const free = d.slots.length > 0
          const selected = d.date === day
          return (
            <li key={d.date}>
              <button
                type="button"
                disabled={!free}
                aria-pressed={selected}
                aria-label={`${chip.weekday} ${chip.day}, ${longDay(d.date)}`}
                onClick={() => setDay(d.date)}
                className={`min-h-16 w-full rounded-md py-2 text-center text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  selected ? 'bg-accent text-on-accent' : 'bg-fill text-ink hover:bg-fill-strong'
                }`}
              >
                <span className="text-xs">{chip.weekday}</span>
                <br />
                <span className="text-base font-semibold">{chip.day}</span>
              </button>
            </li>
          )
        })}
      </ul>

      {weekIsEmpty ? (
        <div className="flex flex-col gap-3">
          <Notice tone="info">{P.noSlotsWeek}</Notice>
          {data.nextAvailable ? (
            <SecondaryButton
              onClick={() => go(mondayOf(data.nextAvailable as string), data.nextAvailable)}
            >
              {fmt(P.nextAvailable, { date: longDay(data.nextAvailable) })}
            </SecondaryButton>
          ) : (
            <p className="text-sm text-muted">{fmt(P.noSlotsAhead, { date: longDay(data.lastDate) })}</p>
          )}
        </div>
      ) : day ? (
        <section aria-label={fmt(P.slotsOf, { date: longDay(day) })} className="flex flex-col gap-3">
          <h3 className="font-medium text-ink first-letter:uppercase">{longDay(day)}</h3>
          {[morning, afternoon].map((group, i) =>
            group.length > 0 ? (
              <div key={i} className="flex flex-col gap-2">
                <p className="text-sm text-muted">{i === 0 ? P.morning : P.afternoon}</p>
                <div className="grid grid-cols-4 gap-2">
                  {group.map((slot) => (
                    <button
                      key={slot.start}
                      type="button"
                      onClick={() => onPick(slot)}
                      className="min-h-12 rounded-md bg-fill text-base font-medium text-ink transition-colors hover:bg-accent hover:text-on-accent"
                    >
                      {clockTime(slot.start)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null,
          )}
        </section>
      ) : (
        <p className="text-sm text-muted">{P.noSlotsDay}</p>
      )}
    </div>
  )
}
