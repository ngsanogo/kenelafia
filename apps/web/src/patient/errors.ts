import { P } from './strings'

/** Final refusals: offer a way on, not "try again". */
const FINAL = new Set(['site.not_found', 'site.unverified', 'manage.not_found', 'missing-link'])

export function canRetry(code: string): boolean {
  return !FINAL.has(code)
}

export function errorText(code: string): string {
  switch (code) {
    case 'offline':
      return P.errors.offline
    case 'site.not_found':
      return P.errors.siteUnknown
    case 'site.unverified':
      return P.errors.siteUnverified
    case 'rate.limited':
      return P.errors.rateLimited
    case 'booking.slot_taken':
    case 'booking.unavailable':
      return P.errors.slotTaken
    case 'booking.too_many_pending':
      return P.errors.tooManyPending
    case 'booking.blocked':
      return P.errors.blocked
    case 'booking.closed':
    case 'booking.not_configured':
      return P.errors.closed
    case 'manage.too_late':
      return P.manage.tooLateNoPhone
    case 'manage.not_found':
      return P.manage.notFound
    case 'manage.busy':
      return P.errors.busy
    case 'manage.pending':
      return P.errors.pending
    case 'ecosystem.profile_not_found':
      return P.errors.profileGone
    case 'missing-link':
      return P.errors.missingLink
    default:
      return P.errors.failed
  }
}
