/**
 * Public site lookup and booking rules read from `sites.config`.
 */
import type pg from 'pg'
import {
  DEFAULT_BOOKING_POLICY,
  DEFAULT_CURRENCY,
  instantToWallClock,
  isCallingCode,
  isCurrency,
  isLatitude,
  isLongitude,
  isTimeZone,
  moduleContextFromConfig,
  parseBookingPolicy,
  resolveModuleFlags,
  type BookingPolicy,
  type ProblemCode,
} from '@kenelafia/api-contract'

const SITE_ID = /^[A-Za-z0-9_-]{1,80}$/

export type Fail = { ok: false; code: ProblemCode }

export interface SiteRow {
  id: string
  name: string
  status: string
  verified_at: Date | null
  config: unknown
}

async function readActiveSite(pool: pg.Pool, siteId: string): Promise<SiteRow | undefined> {
  if (!SITE_ID.test(siteId)) return undefined
  const { rows } = await pool.query<SiteRow>(
    `SELECT id, name, status, verified_at, config FROM sites WHERE id = $1`,
    [siteId],
  )
  const site = rows[0]
  if (!site || site.status !== 'active') return undefined
  return site
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** A verified, active site, or why the page cannot use it. */
export async function publicSite(
  pool: pg.Pool,
  siteId: string,
): Promise<{ ok: true; site: SiteRow } | Fail> {
  const site = await readActiveSite(pool, siteId)
  if (!site) return { ok: false, code: 'site.not_found' }
  if (site.verified_at == null) return { ok: false, code: 'site.unverified' }
  return { ok: true, site }
}

/**
 * The facility's booking rules and its clock. A facility without a time zone, or whose stored policy
 * does not read, is not ready: offering slots against a guessed clock could book a time that has
 * already passed. A policy never written is the default one. Booking is the agenda module's: a
 * facility that did not buy the agenda reads as one that closed online booking.
 */
export interface BookingRules {
  policy: BookingPolicy
  timeZone: string
  /** Now, on the facility's wall clock. */
  now: string
  callingCode?: string
}

export function bookingRules(site: SiteRow): ({ ok: true } & BookingRules) | Fail {
  const config = asRecord(site.config)
  const timeZone = config?.timeZone
  if (!isTimeZone(timeZone)) return { ok: false, code: 'booking.not_configured' }
  const policy =
    config?.booking === undefined ? DEFAULT_BOOKING_POLICY : parseBookingPolicy(config.booking)
  if (!policy) return { ok: false, code: 'booking.not_configured' }
  const agenda = resolveModuleFlags(moduleContextFromConfig(config)).agenda
  const callingCode = isCallingCode(config?.callingCode) ? config.callingCode : undefined
  return {
    ok: true,
    policy: agenda ? policy : { ...policy, enabled: false },
    timeZone,
    now: instantToWallClock(Date.now(), timeZone),
    ...(callingCode ? { callingCode } : {}),
  }
}

/** The currency the facility counts in: the prices it publishes are in it. */
export function facilityCurrencyOf(config: unknown): string {
  const currency = asRecord(config)?.currency
  return isCurrency(currency) ? currency : DEFAULT_CURRENCY
}

/** Optional printed-header contact fields already stored on `sites.config` (facility.ts SiteConfig). */
export function publicContactOf(config: unknown): {
  phone?: string
  address?: string
  city?: string
  latitude?: number
  longitude?: number
} {
  const row = asRecord(config)
  if (!row) return {}
  const trim = (v: unknown): string | undefined =>
    typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
  // A lone coordinate is not a place on the map; the contract owns the WGS84 bounds.
  const latitude = isLatitude(row.latitude) ? row.latitude : undefined
  const longitude = isLongitude(row.longitude) ? row.longitude : undefined
  const point = latitude !== undefined && longitude !== undefined ? { latitude, longitude } : {}
  return {
    phone: trim(row.phone),
    address: trim(row.address),
    city: trim(row.city),
    ...point,
  }
}
