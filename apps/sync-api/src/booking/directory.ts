/**
 * The public directory of facilities.
 *
 * It lists the active, verified facilities whose online booking is open and that chose to appear
 * (`BookingPolicy.directoryListed`, off by default), searched by city, specialty and optionally a
 * map bounding box. What it shows of each is what the facility's own public page already
 * publishes, plus coordinates when it published them.
 *
 * A facility's specialties and first free time cost a read of its configuration and its agenda, so
 * they are kept ten minutes in this process — except a facility with nothing bookable yet, which is
 * read again on the next search, and a facility whose desk has just changed its motives, agendas,
 * tariffs, staff or site configuration, which `forgetDirectoryCard` drops at once. Whether a
 * facility is listed at all, its name and its address are read on every search: a facility that
 * leaves the directory leaves it at once.
 */
import type pg from 'pg'
import {
  DIRECTORY_MAX_RESULTS,
  matchesDirectoryQuery,
  orderDirectory,
  specialtiesOf,
  topCities,
  type DirectoryCitiesResponse,
  type DirectoryEntry,
  type DirectoryQuery,
  type DirectoryResponse,
  type Specialty,
} from '@kenelafia/api-contract'
import { withTenant } from '../db/db.js'
import { readBookingSetup } from './catalog.js'
import {
  bookingRules,
  firstOpening,
  publicContactOf,
  type BookingRules,
  type SiteRow,
} from './service.js'

const CARD_TTL_MS = 10 * 60_000

interface Card {
  specialties: Specialty[]
  firstOpening: string | null
  expires: number
}

const cards = new Map<string, Card>()

/**
 * The entity kinds a facility's card is computed from: what it offers (motives and their tariffs)
 * and who receives (agendas, and the staff whose names and accounts the catalogue reads).
 */
export const DIRECTORY_CARD_KINDS: ReadonlySet<string> = new Set([
  'VisitMotive',
  'PractitionerAgenda',
  'Tariff',
  'User',
])

/** Drop a facility's card, so the next search reads what its desk just published. */
export function forgetDirectoryCard(siteId: string): void {
  cards.delete(siteId)
}

async function cardOf(pool: pg.Pool, site: SiteRow, rules: BookingRules): Promise<Card> {
  const cached = cards.get(site.id)
  if (cached && cached.expires > Date.now()) return cached
  const card = await withTenant(pool, site.id, async (client) => {
    const setup = await readBookingSetup(client, site.id)
    return {
      specialties: specialtiesOf(setup.clinicians),
      firstOpening: await firstOpening(client, site.id, setup, rules),
      expires: Date.now() + CARD_TTL_MS,
    }
  })
  // A facility setting up has no bookable clinician yet: its card is cheap to read and must not
  // hide it for ten minutes once its first agenda arrives.
  if (card.specialties.length > 0) cards.set(site.id, card)
  return card
}

export async function searchDirectory(pool: pg.Pool, query: DirectoryQuery): Promise<DirectoryResponse> {
  // The JSON test only narrows the read; `bookingRules` below is the check that decides.
  const { rows } = await pool.query<SiteRow>(
    `SELECT id, name, status, verified_at, config FROM sites
      WHERE status = 'active'
        AND verified_at IS NOT NULL
        AND config->'booking'->>'directoryListed' = 'true'
      ORDER BY id`,
  )
  const candidates: {
    site: SiteRow
    rules: BookingRules
    listed: Omit<DirectoryEntry, 'specialties' | 'firstOpening'>
  }[] = []
  for (const site of rows) {
    const rules = bookingRules(site)
    if (!rules.ok || !rules.policy.enabled || !rules.policy.directoryListed) continue
    const contact = publicContactOf(site.config)
    const listed = {
      siteId: site.id,
      siteName: site.name,
      ...(contact.city ? { city: contact.city } : {}),
      ...(contact.address ? { address: contact.address } : {}),
      ...(contact.latitude !== undefined ? { latitude: contact.latitude } : {}),
      ...(contact.longitude !== undefined ? { longitude: contact.longitude } : {}),
      paymentMethods: rules.policy.paymentMethods,
      languages: rules.policy.languages,
    }
    // City and map box are on the site row: filter before reading the facility's agenda.
    if (
      (query.city !== undefined || query.box !== undefined) &&
      !matchesDirectoryQuery(
        { ...listed, specialties: [] },
        {
          ...(query.city !== undefined ? { city: query.city } : {}),
          ...(query.box ? { box: query.box } : {}),
        },
      )
    ) {
      continue
    }
    candidates.push({ site, rules, listed })
  }
  const cards = await Promise.all(
    candidates.map((candidate) => cardOf(pool, candidate.site, candidate.rules)),
  )
  const matched: DirectoryEntry[] = []
  candidates.forEach((candidate, index) => {
    const card = cards[index]
    if (!card) return
    const entry: DirectoryEntry = {
      ...candidate.listed,
      specialties: card.specialties,
      firstOpening: card.firstOpening,
    }
    if (matchesDirectoryQuery(entry, query)) matched.push(entry)
  })
  return {
    entries: orderDirectory(matched).slice(0, DIRECTORY_MAX_RESULTS),
    truncated: matched.length > DIRECTORY_MAX_RESULTS,
  }
}

/**
 * The cities where facilities are listed — what the public home offers as one-tap searches, so it
 * names the places a deployment serves rather than a list written into the product.
 */
export async function directoryCities(pool: pg.Pool): Promise<DirectoryCitiesResponse> {
  const { rows } = await pool.query<SiteRow>(
    `SELECT id, name, status, verified_at, config FROM sites
      WHERE status = 'active'
        AND verified_at IS NOT NULL
        AND config->'booking'->>'directoryListed' = 'true'`,
  )
  const cities: string[] = []
  for (const site of rows) {
    const rules = bookingRules(site)
    if (!rules.ok || !rules.policy.enabled || !rules.policy.directoryListed) continue
    const city = publicContactOf(site.config).city
    if (city) cities.push(city)
  }
  return { cities: topCities(cities) }
}
