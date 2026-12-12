/**
 * Facility wall clocks (`YYYY-MM-DD`, `YYYY-MM-DDTHH:mm:ss`) formatted on UTC — never shifted by
 * the phone's time zone.
 */
import {
  addIsoDays,
  DEFAULT_CURRENCY,
  formatMoney,
  wallClockToInstant,
  type PublicMotive,
} from '@kenelafia/api-contract'
import { P, fmt, getIntlLocaleTag } from './strings'
import { getActiveLocale } from '@kenelafia/i18n/locale'
import { languageNameIn } from '@kenelafia/i18n/languageNames'

function utcNoon(date: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12))
}

export function longDay(date: string): string {
  return new Intl.DateTimeFormat(getIntlLocaleTag(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(utcNoon(date))
}

export function longDate(date: string): string {
  return new Intl.DateTimeFormat(getIntlLocaleTag(), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(utcNoon(date))
}

/** What a date field holds, in words, once its year is whole (`0202` is a year being typed). */
export function typedDateInWords(value: string): string | undefined {
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) ? longDate(value) : undefined
}

export function dayChip(date: string): { weekday: string; day: string; month: string } {
  const at = utcNoon(date)
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(getIntlLocaleTag(), { ...options, timeZone: 'UTC' }).format(at)
  return {
    weekday: part({ weekday: 'short' }),
    day: part({ day: 'numeric' }),
    month: part({ month: 'short' }),
  }
}

/** ISO weekday 1=Monday … 7=Sunday. */
export function weekdayName(weekday: number): string {
  // 2024-01-01 was a Monday.
  return new Intl.DateTimeFormat(getIntlLocaleTag(), { weekday: 'long', timeZone: 'UTC' }).format(
    utcNoon(addIsoDays('2024-01-01', weekday - 1)),
  )
}

/** Name in the reader's locale even when the browser has no native name for the code. */
export function languageName(code: string): string {
  return languageNameIn(getActiveLocale(), code)
}

export function clockTime(wall: string): string {
  return wall.slice(11, 16)
}

export function mondayOf(date: string): string {
  const weekday = (utcNoon(date).getUTCDay() + 6) % 7
  return addIsoDays(date, -weekday)
}

function amount(value: number): string {
  return new Intl.NumberFormat(getIntlLocaleTag()).format(value)
}

export function specialtyLabel(code: string | undefined): string | undefined {
  return code ? (P.specialty as Record<string, string>)[code] : undefined
}

/** A price in smallest units. CFA francs are said the way patients write them. */
export function priceText(price: number, currency = DEFAULT_CURRENCY): string {
  return currency === 'XOF' || currency === 'XAF'
    ? fmt(P.price, { amount: amount(price) })
    : formatMoney(price, currency, getIntlLocaleTag())
}

export function motiveDetail(
  motive: Pick<PublicMotive, 'durationMinutes' | 'priceXof'>,
  currency?: string,
): string {
  const parts = [fmt(P.minutes, { n: motive.durationMinutes })]
  if (motive.priceXof !== undefined) parts.push(priceText(motive.priceXof, currency))
  return parts.join(' · ')
}

function icsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/([,;])/g, '\\$1')
}

function icsWall(wall: string): string {
  return wall.replace(/[-:]/g, '').slice(0, 15)
}

function icsInstant(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'
}

const ICS_LINE_OCTETS = 75

/**
 * Fold to 75 octets (RFC 5545 §3.1): continuations start with a space; never split a multi-byte
 * character.
 */
function fold(line: string): string {
  const encoder = new TextEncoder()
  const parts: string[] = []
  let current = ''
  let octets = 0
  for (const char of line) {
    const size = encoder.encode(char).length
    // Continuation's leading space counts toward its 75 octets.
    const limit = parts.length === 0 ? ICS_LINE_OCTETS : ICS_LINE_OCTETS - 1
    if (octets + size > limit) {
      parts.push(current)
      current = ''
      octets = 0
    }
    current += char
    octets += size
  }
  parts.push(current)
  return parts.join('\r\n ')
}

/**
 * With a facility IANA zone, times are real UTC instants (correct wherever the phone is set);
 * without it they float at the facility wall clock. Carries manage URL and a 2h reminder.
 */
export function calendarEvent(input: {
  uid: string
  start: string
  end: string
  /** Facility IANA zone; absent → floating times. */
  timeZone?: string
  summary: string
  location: string
  description: string
  url?: string
  alarm?: string
  now?: Date
}): string {
  const { timeZone } = input
  const at = (wall: string) =>
    timeZone ? icsInstant(wallClockToInstant(wall, timeZone)) : icsWall(wall)
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kene Lafia//Online booking//EN',
    'BEGIN:VEVENT',
    `UID:${input.uid}`,
    `DTSTAMP:${icsInstant((input.now ?? new Date()).getTime())}`,
    `DTSTART:${at(input.start)}`,
    `DTEND:${at(input.end)}`,
    `SUMMARY:${icsText(input.summary)}`,
    `LOCATION:${icsText(input.location)}`,
    `DESCRIPTION:${icsText(input.description)}`,
    ...(input.url ? [`URL:${input.url}`] : []),
    ...(input.alarm
      ? [
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          'TRIGGER:-PT2H',
          `DESCRIPTION:${icsText(input.alarm)}`,
          'END:VALARM',
        ]
      : []),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n')
}
