import { getIntlLocaleTag } from '@/i18n/locale'
import { recordedCalendarDay } from '@/core/clock'
import { formatDayMedium } from '@/ui/agenda/agendaFormat'

/**
 * The x axis of the trend charts: which points get a label, and what the label says.
 *
 * Every chart draws in a 320-unit-wide view box and the 12-unit labels scale with it, so the room a
 * label needs is the same at every rendered width — the choice can be made once, in view-box units.
 */

/** Width of one label character in view-box units, rounded up (12-unit text, wide digits). */
const CHAR_WIDTH = 7
/** Clear space kept between two labels. */
const LABEL_GAP = 8

type TickAnchor = 'start' | 'middle' | 'end'

export interface Tick {
  index: number
  anchor: TickAnchor
}

/**
 * Picks the points whose label is drawn so that no two labels overlap.
 *
 * The first label starts at its point and the last one ends at its point, so both stay inside the
 * plot; the last (most recent) one always wins a collision. The ones in between are kept, left to
 * right, only where they clear both their kept neighbour and the last label.
 */
export function pickTicks(xs: readonly number[], labels: readonly string[]): Tick[] {
  const n = Math.min(xs.length, labels.length)
  if (n === 0) return []
  if (n === 1) return [{ index: 0, anchor: 'middle' }]

  const extent = ({ index, anchor }: Tick): [number, number] => {
    const width = labels[index].length * CHAR_WIDTH
    const x = xs[index]
    if (anchor === 'start') return [x, x + width]
    if (anchor === 'end') return [x - width, x]
    return [x - width / 2, x + width / 2]
  }

  const last: Tick = { index: n - 1, anchor: 'end' }
  const [lastStart] = extent(last)
  const first: Tick = { index: 0, anchor: 'start' }
  if (extent(first)[1] + LABEL_GAP > lastStart) return [last]

  const kept: Tick[] = [first]
  for (let index = 1; index < n - 1; index++) {
    const tick: Tick = { index, anchor: 'middle' }
    const [start, end] = extent(tick)
    const previousEnd = extent(kept[kept.length - 1])[1]
    if (start >= previousEnd + LABEL_GAP && end + LABEL_GAP <= lastStart) kept.push(tick)
  }
  kept.push(last)
  return kept
}

/** About eleven months: past this, a day and a month no longer say which year a point is in. */
const LONG_SPAN_DAYS = 330

/**
 * Labels for a date axis: "14 juil." while the series spans under a year, "juil. 2025" beyond, so
 * a five-year series never shows two different years under the same day.
 */
export function dateAxisLabels(dates: readonly string[]): string[] {
  const days = dates.map(recordedCalendarDay)
  const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  const times = days.filter(isDay).map((d) => Date.parse(`${d}T12:00:00`))
  const spanDays = times.length > 1 ? (Math.max(...times) - Math.min(...times)) / 86_400_000 : 0
  const monthYear = new Intl.DateTimeFormat(getIntlLocaleTag(), { month: 'short', year: 'numeric' })
  return days.map((d) => {
    // Anything that is not a day comes back as it is rather than as "Invalid Date".
    if (!isDay(d)) return d
    return spanDays <= LONG_SPAN_DAYS ? formatDayMedium(d) : monthYear.format(new Date(`${d}T12:00:00`))
  })
}

/**
 * Smallest vertical span a chart draws for a measure, in the measure's unit. Under it, a difference
 * between two visits that means nothing fills the whole plot: a height of 175.9–176.1 cm was drawn
 * as a climb. A display scale, not a clinical threshold: it decides how much of the axis a change
 * takes, never whether the change matters.
 */
const MIN_AXIS_SPAN: Readonly<Record<string, number>> = {
  poids: 4,
  taille: 6,
  imc: 2,
  'ta-systolique': 40,
  'ta-diastolique': 40,
  'frequence-cardiaque': 20,
  pouls: 20,
  temperature: 1.5,
  spo2: 6,
  'hauteur-uterine': 6,
  'taux-hemoglobine': 3,
}

/** The minimum span for a measure; an unlisted one gets 5 % of its mean size (at least 1). */
export function minAxisSpanFor(conceptCode: string, values: readonly number[]): number {
  const listed = MIN_AXIS_SPAN[conceptCode]
  if (listed != null) return listed
  const mean = values.length ? values.reduce((a, v) => a + Math.abs(v), 0) / values.length : 0
  return Math.max(1, mean * 0.05)
}

/**
 * The value axis bounds: the values (and any reference line) with a tenth of margin either side,
 * widened around their middle to `minSpan` when they span less.
 */
export function valueRange(values: readonly number[], minSpan = 0): { yMin: number; yMax: number } {
  let min = Math.min(...values)
  let max = Math.max(...values)
  if (max - min < minSpan) {
    const mid = (min + max) / 2
    min = mid - minSpan / 2
    max = mid + minSpan / 2
  }
  const span = max - min || 1
  const pad = span * 0.1
  return { yMin: min - pad, yMax: max + pad }
}

/** A value-axis figure in the reader's notation (75,8), to one decimal. */
export function formatAxisValue(v: number): string {
  return new Intl.NumberFormat(getIntlLocaleTag(), { maximumFractionDigits: 1 }).format(
    Math.round(v * 10) / 10,
  )
}
