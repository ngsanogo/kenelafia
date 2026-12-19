import { parseDirectoryQuery, type DirectoryQuery } from '@kenelafia/api-contract'
import { CLINICAL_BASE, clinicalRootHref, patientAccountHref } from '@/app/proRoute'
import { trimTrailingSlashes } from '@/app/trimTrailingSlashes'

const SITE_ID = /^[A-Za-z0-9_-]{1,80}$/

/** Clinical PWA base: facility login, `/pro/compte`, `/pro/platform`. Patients use `/patient`. */
export const CLINICAL_APP_PATH = CLINICAL_BASE

/**
 * `account` → the old `/compte` address, sent on to `/patient`; `not-found` → anything else (nginx
 * serves this with 404).
 */
export type PatientPage =
  | 'home'
  | 'booking'
  | 'manage'
  | 'profile'
  | 'directory'
  | 'legal'
  | 'professionals'
  | 'account'
  | 'not-found'

export const PROFESSIONALS_PATH = '/professionnels'

/** `/rdv|cabinet/<siteId>` id, or `''` if the path could not name a valid site. */
export function siteIdFromPath(pathname: string): string {
  const match = /^\/(?:rdv|cabinet)\/([^/]*)\/?$/.exec(pathname)
  if (!match) return ''
  try {
    const siteId = decodeURIComponent(match[1] ?? '')
    return SITE_ID.test(siteId) ? siteId : ''
  } catch {
    return ''
  }
}

/** `/r/<token>` secret, or `''` when the path holds none. */
export function manageTokenFromPath(pathname: string): string {
  const match = /^\/r\/([A-Za-z0-9_-]{22})\/?$/.exec(pathname)
  return match?.[1] ?? ''
}

export function patientPageOf(pathname: string): PatientPage {
  const trimmed = trimTrailingSlashes(pathname)
  if (trimmed === '/') return 'home'
  const first = trimmed.split('/')[1] ?? ''
  if (first === 'legal') return 'legal'
  if (first === 'r') return 'manage'
  if (first === 'cabinet') return 'profile'
  if (first === 'annuaire') return 'directory'
  if (first === 'professionnels') return 'professionals'
  if (first === 'rdv') return 'booking'
  if (trimmed === '/compte') return 'account'
  return 'not-found'
}

export const bookingPath = (siteId: string) => `/rdv/${encodeURIComponent(siteId)}`
export const profilePath = (siteId: string) => `/cabinet/${encodeURIComponent(siteId)}`

export const accountPath = () => patientAccountHref()

export const clinicalAppHref = () => clinicalRootHref()

export const managePath = (token: string) => `/r/${encodeURIComponent(token)}`

/**
 * OSM directions to published coords, else address lookup; `null` if neither. Plain link — nothing
 * loads from OSM until the patient follows it.
 */
export function directionsHref(place: {
  latitude?: number
  longitude?: number
  address?: string
  city?: string
}): string | null {
  if (place.latitude !== undefined && place.longitude !== undefined) {
    return `https://www.openstreetmap.org/directions?route=${encodeURIComponent(`;${place.latitude},${place.longitude}`)}`
  }
  const text = [place.address, place.city].filter(Boolean).join(', ')
  return text ? `https://www.openstreetmap.org/directions?to=${encodeURIComponent(text)}` : null
}

export const telHref = (phone: string) => `tel:${phone.replace(/[^+0-9]/g, '')}`
/** Five decimals ≈ 1 m — short enough for a shareable directory URL. */
function degreeParam(value: number): string {
  return String(Math.round(value * 1e5) / 1e5)
}

export function directorySearchPath(query: DirectoryQuery): string {
  const params = new URLSearchParams()
  if (query.city) params.set('ville', query.city)
  if (query.specialty) params.set('specialite', query.specialty)
  if (query.box) {
    params.set('nord', degreeParam(query.box.north))
    params.set('sud', degreeParam(query.box.south))
    params.set('est', degreeParam(query.box.east))
    params.set('ouest', degreeParam(query.box.west))
  }
  const search = params.toString()
  return search ? `/annuaire?${search}` : '/annuaire'
}

export function directoryQueryFromSearch(search: string): DirectoryQuery {
  const params = new URLSearchParams(search)
  return (
    parseDirectoryQuery({
      city: params.get('ville'),
      specialty: params.get('specialite'),
      north: params.get('nord'),
      south: params.get('sud'),
      east: params.get('est'),
      west: params.get('ouest'),
    }) ??
    parseDirectoryQuery({ city: params.get('ville') }) ??
    {}
  )
}
