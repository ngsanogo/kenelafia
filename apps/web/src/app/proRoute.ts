/**
 * Clinical PWA addresses under `/pro/`: real paths (History API), never a hash.
 *
 * `/pro/` is the product/deploy boundary (service-worker scope + clinical `index.html`), not a
 * role prefix. Screen ids only — never a patient id (history, autocomplete, screenshots).
 *
 * Doors: `/pro/compte`, `/pro/platform`. Shell screens: `/pro/home`, `/pro/settings`, …
 *
 * The person account has a second address, `/patient`, for patients: same document and same
 * screen, without « pro » in what they read. Staff reach it from the clinical app at `/pro/compte`.
 */

import { trimTrailingSlashes } from '@/app/trimTrailingSlashes'
import { legacyBookingPath } from '@/booking/publicRoute'

export const CLINICAL_BASE = '/pro'

/** The person account as patients reach it, from the public pages. */
const PATIENT_ACCOUNT_PATH = '/patient'

const ACCOUNT_SEG = 'compte'
const PLATFORM_SEG = 'platform'

/** Reserved path segments that are doors, never workspace screen ids. */
const DOOR_SEGS = new Set([ACCOUNT_SEG, PLATFORM_SEG])

export type ProLocation =
  { door: 'compte' } | { door: 'platform' } | { door: 'shell'; tab: string | null }

/** `/pro/<seg>` or `/pro/` / `/pro`. */
export function parseProPath(pathname: string): ProLocation | null {
  const trimmed = trimTrailingSlashes(pathname)
  if (trimmed === CLINICAL_BASE) return { door: 'shell', tab: null }
  if (!trimmed.startsWith(`${CLINICAL_BASE}/`)) return null
  const rest = trimmed.slice(CLINICAL_BASE.length + 1)
  if (!rest || rest.includes('/')) return null
  if (!/^[a-z-]+$/.test(rest)) return null
  if (rest === ACCOUNT_SEG) return { door: 'compte' }
  if (rest === PLATFORM_SEG) return { door: 'platform' }
  return { door: 'shell', tab: rest }
}

export function accountHref(): string {
  return `${CLINICAL_BASE}/${ACCOUNT_SEG}`
}

/** The person account for a patient: linked from the public pages, the booking and messages. */
export function patientAccountHref(): string {
  return PATIENT_ACCOUNT_PATH
}

export function platformHref(): string {
  return `${CLINICAL_BASE}/${PLATFORM_SEG}`
}

export function clinicalRootHref(): string {
  return `${CLINICAL_BASE}/`
}

/** Path for a shell screen; doors are never screen ids. */
export function workspacePath(tab: string): string {
  if (DOOR_SEGS.has(tab)) throw new Error(`workspacePath: "${tab}" is a door, not a screen`)
  return `${CLINICAL_BASE}/${tab}`
}

export function isAccountPath(pathname: string = window.location.pathname): boolean {
  if (trimTrailingSlashes(pathname) === PATIENT_ACCOUNT_PATH) return true
  return parseProPath(pathname)?.door === 'compte'
}

export function isPlatformPath(pathname: string = window.location.pathname): boolean {
  return parseProPath(pathname)?.door === 'platform'
}

/**
 * Write a `/pro/…` address and tell listeners (App, workspace) without a full reload.
 * `push` adds history; `replace` updates the current entry (first paint, leaving a door).
 */
export function navigatePro(path: string, mode: 'push' | 'replace' = 'push'): void {
  const url = path.startsWith(CLINICAL_BASE) ? path : `${CLINICAL_BASE}/${path.replace(/^\//, '')}`
  if (window.location.pathname === url && !window.location.hash) return
  if (mode === 'push') window.history.pushState(null, '', url)
  else window.history.replaceState(window.history.state, '', url)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

/**
 * Turn a legacy clinical hash (`#/compte`, `#/home`, …) into a path under `/pro/`.
 * Returns a full patient URL when the hash is an old booking link; otherwise rewrites in place
 * and returns `null`. Call before mounting the clinical app.
 */
export function migrateLegacyProHash(
  hash: string = window.location.hash,
  pathname: string = window.location.pathname,
): string | null {
  const booking = legacyBookingPath(hash)
  if (booking) return booking

  const match = /^#\/([a-z-]+)\/?/.exec(hash)
  if (!match) return null
  const seg = match[1] ?? ''
  if (!seg) return null

  const target = `${CLINICAL_BASE}/${seg}`
  const onClinical = pathname === CLINICAL_BASE || pathname.startsWith(`${CLINICAL_BASE}/`)

  // Same document: drop the hash. Elsewhere (e.g. `/#/compte` on patient.html): leave for the
  // account a patient reaches, or for /pro/.
  if (onClinical) {
    window.history.replaceState(window.history.state, '', target)
    return null
  }
  return seg === ACCOUNT_SEG ? PATIENT_ACCOUNT_PATH : target
}
