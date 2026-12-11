/**
 * Public facility page and directory helpers (opening hours union, search, ranking).
 * Pure: no database, no clock read.
 */

import type { IsoWeekday, WeeklyRange } from './bookingSlots.js'
import type { AcceptedPaymentMethod } from './bookingPolicy.js'
import { inBoundingBox, parseBoundingBox, type BoundingBox } from './geo.js'
import { SPECIALTIES, isSpecialty, type Specialty } from './specialties.js'

/** One day the facility receives, its hours merged where two clinicians' ranges touch or overlap. */
export interface OpeningDay {
  weekday: IsoWeekday
  /** `HH:mm`, in order, never overlapping. */
  ranges: { start: string; end: string }[]
}

/** When the facility receives: per weekday, in order, the union of its clinicians' hours. */
export function openingHoursOf(weeklies: Iterable<readonly WeeklyRange[]>): OpeningDay[] {
  const byDay = new Map<IsoWeekday, { start: string; end: string }[]>()
  for (const weekly of weeklies) {
    for (const range of weekly) {
      byDay.set(range.weekday, [
        ...(byDay.get(range.weekday) ?? []),
        { start: range.start, end: range.end },
      ])
    }
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a - b)
    .map(([weekday, ranges]) => {
      const merged: { start: string; end: string }[] = []
      // `HH:mm` strings sort as the times they name.
      for (const range of [...ranges].sort((a, b) => a.start.localeCompare(b.start))) {
        const last = merged[merged.length - 1]
        if (last && range.start <= last.end) {
          if (range.end > last.end) last.end = range.end
        } else {
          merged.push({ ...range })
        }
      }
      return { weekday, ranges: merged }
    })
}

/** The most facilities one directory answer lists; past it, the page asks to narrow the search. */
export const DIRECTORY_MAX_RESULTS = 100

/** The longest city a search may name. */
export const DIRECTORY_CITY_MAX = 80

/** A facility as the directory lists it. */
export interface DirectoryEntry {
  siteId: string
  siteName: string
  city?: string
  address?: string
  /** WGS84 decimal degrees when the facility published both; absent → not drawn on the map. */
  latitude?: number
  longitude?: number
  /** What its online clinicians practise, in `SPECIALTIES` order. */
  specialties: Specialty[]
  /**
   * The first time a new patient may book, on the facility's own clock; `null` when it has none
   * within its booking horizon.
   */
  firstOpening: string | null
  paymentMethods: AcceptedPaymentMethod[]
  languages: string[]
}

export interface DirectoryQuery {
  city?: string
  specialty?: Specialty
  /** Map viewport; a facility without coordinates never matches it. */
  box?: BoundingBox
}

export interface DirectoryResponse {
  entries: DirectoryEntry[]
  /** More facilities matched than the answer lists: the page asks to narrow the search. */
  truncated: boolean
}

/** How many cities the public home offers as one-tap searches. */
export const DIRECTORY_CITIES_MAX = 12

/** The cities where listed facilities are, most facilities first (`GET /directory/cities`). */
export interface DirectoryCitiesResponse {
  cities: string[]
}

/**
 * The cities to offer from the listed facilities' cities: one per city whatever its case and
 * accents (written as most facilities write it), most facilities first, then by name.
 */
export function topCities(cities: readonly string[], max = DIRECTORY_CITIES_MAX): string[] {
  const byKey = new Map<string, { count: number; spellings: Map<string, number> }>()
  for (const raw of cities) {
    const city = raw.trim()
    const key = searchKey(city)
    if (key === '') continue
    const entry = byKey.get(key) ?? { count: 0, spellings: new Map<string, number>() }
    entry.count += 1
    entry.spellings.set(city, (entry.spellings.get(city) ?? 0) + 1)
    byKey.set(key, entry)
  }
  return [...byKey.values()]
    .map(({ count, spellings }) => ({
      count,
      name: [...spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'fr'))
    .slice(0, max)
    .map((c) => c.name)
}

/** Text as a search compares it: lower case, no accents, words separated by one space. */
export function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * A directory search from its query string, or `null` when a parameter is not one the directory
 * knows. An empty parameter is no filter.
 */
export function parseDirectoryQuery(params: {
  city?: string | null
  specialty?: string | null
  north?: string | null
  south?: string | null
  east?: string | null
  west?: string | null
}): DirectoryQuery | null {
  const city = params.city?.trim() ?? ''
  const specialty = params.specialty?.trim() ?? ''
  if (city.length > DIRECTORY_CITY_MAX) return null
  if (specialty !== '' && !isSpecialty(specialty)) return null
  const box = parseBoundingBox(params)
  if (box === null) return null
  return {
    ...(searchKey(city) !== '' ? { city } : {}),
    ...(specialty !== '' ? { specialty: specialty } : {}),
    ...(box !== undefined ? { box } : {}),
  }
}

/**
 * Whether a facility answers a search: its city contains the words typed, it has the specialty, and
 * when a box is asked for its published coordinates sit inside it.
 */
export function matchesDirectoryQuery(
  entry: Pick<DirectoryEntry, 'city' | 'specialties' | 'latitude' | 'longitude'>,
  query: DirectoryQuery,
): boolean {
  if (query.city !== undefined && !searchKey(entry.city ?? '').includes(searchKey(query.city))) {
    return false
  }
  if (query.specialty !== undefined && !entry.specialties.includes(query.specialty)) return false
  if (query.box !== undefined) {
    if (entry.latitude === undefined || entry.longitude === undefined) return false
    return inBoundingBox(entry.latitude, entry.longitude, query.box)
  }
  return true
}

/** Soonest `firstOpening` first, then by name (wall clocks compared as strings within one country). */
export function orderDirectory(entries: readonly DirectoryEntry[]): DirectoryEntry[] {
  return [...entries].sort((a, b) => {
    if (a.firstOpening && b.firstOpening && a.firstOpening !== b.firstOpening) {
      return a.firstOpening < b.firstOpening ? -1 : 1
    }
    if (a.firstOpening && !b.firstOpening) return -1
    if (!a.firstOpening && b.firstOpening) return 1
    return a.siteName.localeCompare(b.siteName)
  })
}

/** The specialties of a facility's clinicians, once each, in `SPECIALTIES` order. */
export function specialtiesOf(clinicians: readonly { specialty?: string }[]): Specialty[] {
  const present = new Set(clinicians.map((c) => c.specialty))
  return SPECIALTIES.filter((s) => present.has(s))
}
