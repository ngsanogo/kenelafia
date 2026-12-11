/**
 * Patient booking URL `/rdv/<siteId>` (patient bundle). Legacy `#/rdv/<siteId>` still resolves.
 */

const SITE_ID = /^[A-Za-z0-9_-]{1,80}$/

export function publicBookingPath(siteId: string): string {
  return `/rdv/${encodeURIComponent(siteId)}`
}

export function publicProfilePath(siteId: string): string {
  return `/cabinet/${encodeURIComponent(siteId)}`
}

/** Built from the app origin so a facility on its own domain shares that domain. */
export function publicBookingUrl(siteId: string, origin: string): string {
  return `${origin}${publicBookingPath(siteId)}`
}

/** Where an old `#/rdv/<siteId>` hash leads, or `null` when it is not one. */
export function legacyBookingPath(hash: string): string | null {
  const match = /^#\/rdv(?:\/([^/?]*))?/.exec(hash)
  if (!match) return null
  let siteId = ''
  try {
    siteId = decodeURIComponent(match[1] ?? '')
  } catch {
    // Malformed escape → no practice; page asks for the facility link.
  }
  return SITE_ID.test(siteId) ? publicBookingPath(siteId) : '/rdv/'
}
