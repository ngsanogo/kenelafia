/**
 * WGS84 points and bounding boxes for the directory. Pure. No coordinates → never match a box
 * (still findable by city text).
 */

/** Inclusive latitude bounds in decimal degrees (WGS84). */
export const LATITUDE_MIN = -90
export const LATITUDE_MAX = 90

/** Inclusive longitude bounds in decimal degrees (WGS84). No antimeridian wrap. */
export const LONGITUDE_MIN = -180
export const LONGITUDE_MAX = 180

/** A map viewport the directory may filter on. West of east; no date-line wrap. */
export interface BoundingBox {
  north: number
  south: number
  east: number
  west: number
}

export function isLatitude(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && value >= LATITUDE_MIN && value <= LATITUDE_MAX
  )
}

export function isLongitude(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= LONGITUDE_MIN &&
    value <= LONGITUDE_MAX
  )
}

/** Both absent, or both present and in range — a lone coordinate is never stored. */
export function isCoherentLocation(
  latitude: number | undefined | null,
  longitude: number | undefined | null,
): boolean {
  if (latitude == null && longitude == null) return true
  return isLatitude(latitude) && isLongitude(longitude)
}

/**
 * A bounding box from query parameters, or `null` when the set is incomplete or not a box.
 * An entirely absent set is `undefined` (no geographic filter).
 */
export function parseBoundingBox(params: {
  north?: string | null
  south?: string | null
  east?: string | null
  west?: string | null
}): BoundingBox | null | undefined {
  const raw = [params.north, params.south, params.east, params.west]
  if (raw.every((v) => v == null || String(v).trim() === '')) return undefined
  if (raw.some((v) => v == null || String(v).trim() === '')) return null
  const north = Number(params.north)
  const south = Number(params.south)
  const east = Number(params.east)
  const west = Number(params.west)
  if (![north, south, east, west].every(Number.isFinite)) return null
  if (!isLatitude(north) || !isLatitude(south) || !isLongitude(east) || !isLongitude(west)) return null
  if (north <= south || west >= east) return null
  return { north, south, east, west }
}

/** Whether a point sits inside the box (inclusive edges). */
export function inBoundingBox(latitude: number, longitude: number, box: BoundingBox): boolean {
  return latitude >= box.south && latitude <= box.north && longitude >= box.west && longitude <= box.east
}
