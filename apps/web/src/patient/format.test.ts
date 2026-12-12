import { describe, expect, it } from 'vitest'
import {
  calendarEvent,
  clockTime,
  languageName,
  longDay,
  mondayOf,
  motiveDetail,
  weekdayName,
} from './format'

describe('patient date formats', () => {
  it('reads a facility day as that day, whatever the phone’s own zone', () => {
    expect(longDay('2026-10-13')).toBe('mardi 13 octobre')
    expect(clockTime('2026-10-13T09:05:00')).toBe('09:05')
  })

  it('names the days of the week from Monday, and the languages a facility speaks', () => {
    expect([1, 3, 7].map(weekdayName)).toEqual(['lundi', 'mercredi', 'dimanche'])
    expect(languageName('fr')).toBe('français')
    expect(languageName('not a code')).toBe('not a code')
  })

  it('says a price in the currency of the facility, cents included', () => {
    const motive = { durationMinutes: 20, priceXof: 2_650 }
    expect(motiveDetail(motive, 'XOF')).toMatch(/^20 min · 2\s650 FCFA$/)
    // A server that does not say it yet publishes francs.
    expect(motiveDetail(motive)).toBe(motiveDetail(motive, 'XOF'))
    expect(motiveDetail(motive, 'EUR')).toMatch(/^20 min · 26,50\s€$/)
  })

  it('finds the Monday a week strip starts on', () => {
    expect(mondayOf('2026-10-13')).toBe('2026-10-12')
    expect(mondayOf('2026-10-18')).toBe('2026-10-12')
    expect(mondayOf('2026-10-12')).toBe('2026-10-12')
  })
})

describe('calendarEvent', () => {
  const event = {
    uid: 'ABCD2345@demo-cdb',
    start: '2026-10-13T09:00:00',
    end: '2026-10-13T09:20:00',
    summary: 'Consultation – Cabinet Démo',
    location: 'Cabinet Démo, 1 avenue de la Paix; Bamako',
    description: 'Avec Dr Awa.\nCode ABCD2345.',
    url: 'https://rdv.example.test/r/abcdefghijklmnopqrstuv',
    alarm: 'Rendez-vous à Cabinet Démo',
    now: new Date('2026-10-12T08:00:00Z'),
  }
  /** The content lines, unfolded as a calendar reads them (RFC 5545 §3.1). */
  const unfolded = (ics: string) => ics.replace(/\r\n /g, '').split('\r\n')

  it('places the visit at its real instant, from the facility’s own zone', () => {
    // 13 October in Paris is summer time (UTC+2); 26 October, after the change, winter (UTC+1).
    const lines = unfolded(calendarEvent({ ...event, timeZone: 'Europe/Paris' }))
    expect(lines).toContain('DTSTART:20261013T070000Z')
    expect(lines).toContain('DTEND:20261013T072000Z')
    const winter = unfolded(
      calendarEvent({
        ...event,
        start: '2026-10-26T09:00:00',
        end: '2026-10-26T09:20:00',
        timeZone: 'Europe/Paris',
      }),
    )
    expect(winter).toContain('DTSTART:20261026T080000Z')
  })

  it('carries the manage link and a reminder two hours before', () => {
    const lines = unfolded(calendarEvent({ ...event, timeZone: 'Europe/Paris' }))
    expect(lines).toContain('URL:https://rdv.example.test/r/abcdefghijklmnopqrstuv')
    const alarm = lines.slice(lines.indexOf('BEGIN:VALARM'), lines.indexOf('END:VALARM') + 1)
    expect(alarm).toEqual([
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT2H',
      'DESCRIPTION:Rendez-vous à Cabinet Démo',
      'END:VALARM',
    ])
    expect(lines.indexOf('END:VALARM')).toBeLessThan(lines.indexOf('END:VEVENT'))
  })

  it('escapes its text and folds every line to 75 octets', () => {
    const ics = calendarEvent({
      ...event,
      timeZone: 'Europe/Paris',
      description: `Avec Dr Awa.\nCode ABCD2345.\nDéplacer ou annuler : ${event.url}`,
    })
    const encoder = new TextEncoder()
    for (const line of ics.split('\r\n')) expect(encoder.encode(line).length).toBeLessThanOrEqual(75)
    const lines = unfolded(ics)
    expect(lines).toContain('DTSTAMP:20261012T080000Z')
    expect(lines).toContain('LOCATION:Cabinet Démo\\, 1 avenue de la Paix\\; Bamako')
    expect(lines).toContain(
      `DESCRIPTION:Avec Dr Awa.\\nCode ABCD2345.\\nDéplacer ou annuler : ${event.url}`,
    )
    expect(lines[0]).toBe('BEGIN:VCALENDAR')
  })

  it('keeps the wall-clock time, floating, when the facility’s zone is not known', () => {
    const lines = unfolded(calendarEvent(event))
    expect(lines).toContain('DTSTART:20261013T090000')
    expect(lines).toContain('DTEND:20261013T092000')
  })
})
