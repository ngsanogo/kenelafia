/**
 * Facility-wide booking policy on `SiteConfig.booking` (horizon, lead, cancel cutoff, directory,
 * public-page copy). Visit motives and weekly hours are synced entities, not this blob.
 * Pure: shared by server and workstation.
 */

export const ACCEPTED_PAYMENT_METHODS = ['cash', 'mobile-money', 'insurance', 'card'] as const
export type AcceptedPaymentMethod = (typeof ACCEPTED_PAYMENT_METHODS)[number]

export interface BookingPolicy {
  /** The public page takes bookings. Off, it shows the facility and says to call. */
  enabled: boolean
  /** How many days ahead, today included, a patient may book. */
  horizonDays: number
  /** How long before the time a slot stops being offered online. */
  minLeadMinutes: number
  /** A patient may cancel or move online until this many hours before the time. */
  cancelCutoffHours: number
  /** The facility appears in the public directory. Off by default: listing is a choice. */
  directoryListed: boolean
  /** How to find the place: landmarks, floor, parking. Shown on the public page. */
  accessInfo?: string
  /** A short presentation of the facility, shown on its public page. */
  presentation?: string
  paymentMethods: AcceptedPaymentMethod[]
  /** Languages spoken at the facility, as ISO 639 codes (`fr`, `bm`, `wo`, `en`). */
  languages: string[]
}

export const BOOKING_HORIZON_MAX_DAYS = 180
export const BOOKING_LEAD_MAX_MINUTES = 7 * 24 * 60
export const BOOKING_CUTOFF_MAX_HOURS = 72
export const BOOKING_TEXT_MAX = 1000
export const BOOKING_LANGUAGES_MAX = 12

/**
 * What a facility that never opened its booking settings gets. Online booking stays closed
 * until the facility saves a policy that opens it; the directory stays unlisted.
 */
export const DEFAULT_BOOKING_POLICY: BookingPolicy = {
  enabled: false,
  horizonDays: 30,
  minLeadMinutes: 60,
  cancelCutoffHours: 2,
  directoryListed: false,
  paymentMethods: ['cash'],
  languages: [],
}

const LANGUAGE = /^[a-z]{2,3}$/

function wholeNumberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function optionalText(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length <= BOOKING_TEXT_MAX)
}

/**
 * Strict read of a booking policy: every field present and well typed, or `null`. The write
 * boundary refuses a `null`; a stored policy that reads `null` was tampered with, and the server then
 * offers no slot rather than guessing.
 */
export function parseBookingPolicy(raw: unknown): BookingPolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const known = new Set([
    'enabled',
    'horizonDays',
    'minLeadMinutes',
    'cancelCutoffHours',
    'directoryListed',
    'accessInfo',
    'presentation',
    'paymentMethods',
    'languages',
  ])
  if (Object.keys(o).some((key) => !known.has(key))) return null
  if (typeof o.enabled !== 'boolean' || typeof o.directoryListed !== 'boolean') return null
  if (!wholeNumberIn(o.horizonDays, 1, BOOKING_HORIZON_MAX_DAYS)) return null
  if (!wholeNumberIn(o.minLeadMinutes, 0, BOOKING_LEAD_MAX_MINUTES)) return null
  if (!wholeNumberIn(o.cancelCutoffHours, 0, BOOKING_CUTOFF_MAX_HOURS)) return null
  if (!optionalText(o.accessInfo) || !optionalText(o.presentation)) return null
  if (
    !Array.isArray(o.paymentMethods) ||
    !o.paymentMethods.every((m) => (ACCEPTED_PAYMENT_METHODS as readonly unknown[]).includes(m)) ||
    new Set(o.paymentMethods).size !== o.paymentMethods.length
  ) {
    return null
  }
  if (
    !Array.isArray(o.languages) ||
    o.languages.length > BOOKING_LANGUAGES_MAX ||
    !o.languages.every((l) => typeof l === 'string' && LANGUAGE.test(l)) ||
    new Set(o.languages).size !== o.languages.length
  ) {
    return null
  }
  const accessInfo =
    typeof o.accessInfo === 'string' && o.accessInfo.trim() ? o.accessInfo.trim() : undefined
  const presentation =
    typeof o.presentation === 'string' && o.presentation.trim() ? o.presentation.trim() : undefined
  return {
    enabled: o.enabled,
    horizonDays: o.horizonDays,
    minLeadMinutes: o.minLeadMinutes,
    cancelCutoffHours: o.cancelCutoffHours,
    directoryListed: o.directoryListed,
    ...(accessInfo ? { accessInfo } : {}),
    ...(presentation ? { presentation } : {}),
    paymentMethods: [...(o.paymentMethods as AcceptedPaymentMethod[])],
    languages: [...(o.languages as string[])],
  }
}

/** A country calling code as dialled from abroad: `+223`, `+33`, `+1`. */
export function isCallingCode(value: unknown): value is string {
  return typeof value === 'string' && /^\+[1-9][0-9]{0,3}$/.test(value)
}
