import { describe, expect, it } from 'vitest'
import {
  matchesDirectoryQuery,
  openingHoursOf,
  orderDirectory,
  parseDirectoryQuery,
  searchKey,
  specialtiesOf,
  topCities,
  type DirectoryEntry,
} from './directory.js'

describe('the facility’s opening hours', () => {
  it('merges the clinicians’ ranges that touch or overlap, day by day, closed days left out', () => {
    expect(
      openingHoursOf([
        [
          { weekday: 1, start: '08:00', end: '12:00' },
          { weekday: 3, start: '14:00', end: '18:00' },
        ],
        [
          { weekday: 1, start: '11:00', end: '13:00' },
          { weekday: 1, start: '13:00', end: '14:00' },
          { weekday: 1, start: '15:00', end: '17:00' },
          { weekday: 3, start: '14:30', end: '16:00' },
        ],
      ]),
    ).toEqual([
      {
        weekday: 1,
        ranges: [
          { start: '08:00', end: '14:00' },
          { start: '15:00', end: '17:00' },
        ],
      },
      { weekday: 3, ranges: [{ start: '14:00', end: '18:00' }] },
    ])
  })

  it('is empty for a facility nobody receives at', () => {
    expect(openingHoursOf([])).toEqual([])
    expect(openingHoursOf([[]])).toEqual([])
  })
})

describe('a directory search', () => {
  it('matches a city whatever its case and accents', () => {
    expect(searchKey('  Ségou-Centre ')).toBe('segou centre')
    const entry = { city: 'Ségou', specialties: [] }
    expect(matchesDirectoryQuery(entry, { city: 'segou' })).toBe(true)
    expect(matchesDirectoryQuery(entry, { city: 'SÉG' })).toBe(true)
    expect(matchesDirectoryQuery(entry, { city: 'Bamako' })).toBe(false)
    expect(matchesDirectoryQuery({ specialties: [] }, { city: 'Ségou' })).toBe(false)
  })

  it('keeps a facility with the specialty asked for', () => {
    const entry = { city: 'Bamako', specialties: ['pediatrics' as const] }
    expect(matchesDirectoryQuery(entry, { specialty: 'pediatrics' })).toBe(true)
    expect(matchesDirectoryQuery(entry, { specialty: 'dentistry' })).toBe(false)
    expect(matchesDirectoryQuery(entry, {})).toBe(true)
  })

  it('reads its parameters strictly, an empty one being no filter', () => {
    expect(parseDirectoryQuery({ city: ' Bamako ', specialty: 'pediatrics' })).toEqual({
      city: 'Bamako',
      specialty: 'pediatrics',
    })
    expect(parseDirectoryQuery({ city: '', specialty: '' })).toEqual({})
    expect(parseDirectoryQuery({ city: ' - ' })).toEqual({})
    expect(parseDirectoryQuery({})).toEqual({})
    expect(parseDirectoryQuery({ specialty: 'astrology' })).toBeNull()
    expect(parseDirectoryQuery({ city: 'x'.repeat(81) })).toBeNull()
  })

  it('keeps a facility inside a map box and drops one without coordinates', () => {
    const box = { north: 13, south: 12, east: -7, west: -9 }
    expect(
      matchesDirectoryQuery({ city: 'Bamako', specialties: [], latitude: 12.6, longitude: -8 }, { box }),
    ).toBe(true)
    expect(
      matchesDirectoryQuery({ city: 'Bamako', specialties: [], latitude: 14, longitude: -8 }, { box }),
    ).toBe(false)
    expect(matchesDirectoryQuery({ city: 'Bamako', specialties: [] }, { box })).toBe(false)
    expect(
      parseDirectoryQuery({
        north: '13',
        south: '12',
        east: '-7',
        west: '-9',
        specialty: 'pediatrics',
      }),
    ).toEqual({ specialty: 'pediatrics', box })
    expect(parseDirectoryQuery({ north: '13', south: '12' })).toBeNull()
  })
})

describe('the directory’s order', () => {
  const entry = (siteName: string, firstOpening: string | null): DirectoryEntry => ({
    siteId: siteName,
    siteName,
    specialties: [],
    firstOpening,
    paymentMethods: [],
    languages: [],
  })

  it('puts the soonest free time first, then the facilities with none by name', () => {
    expect(
      orderDirectory([
        entry('Zeta', null),
        entry('Beta', '2026-10-14T09:00:00'),
        entry('Alpha', null),
        entry('Gamma', '2026-10-13T15:00:00'),
        entry('Delta', '2026-10-13T15:00:00'),
      ]).map((e) => e.siteName),
    ).toEqual(['Delta', 'Gamma', 'Beta', 'Alpha', 'Zeta'])
  })
})

describe('a facility’s specialties', () => {
  it('lists each once, in the reference order, and ignores a clinician without one', () => {
    expect(
      specialtiesOf([
        { specialty: 'pediatrics' },
        {},
        { specialty: 'general-practice' },
        { specialty: 'pediatrics' },
      ]),
    ).toEqual(['general-practice', 'pediatrics'])
  })
})

describe('the cities the home offers', () => {
  it('names each city once, as most facilities write it, most facilities first', () => {
    expect(
      topCities([
        'Bamako',
        'Dakar',
        'bamako',
        'Bamako',
        ' Dakar ',
        'Abidjan',
        '',
        'Ségou',
        'segou',
        'Ségou',
      ]),
    ).toEqual(['Bamako', 'Ségou', 'Dakar', 'Abidjan'])
  })

  it('keeps the first few only', () => {
    expect(topCities(['A', 'B', 'B', 'C'], 2)).toEqual(['B', 'A'])
  })
})
