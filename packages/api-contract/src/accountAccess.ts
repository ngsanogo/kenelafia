/**
 * What closes an open account without anyone deactivating it: its last day, and going unused.
 *
 * The last day (`User.accessEndsOn`, mirrored on `facility_users.access_ends_on`) is a calendar day
 * `YYYY-MM-DD` on the facility's wall clock, the last one on which the person may sign in. The
 * facility's midnight that closes it ends the access, on the server and on every workstation. Pure:
 * the caller passes the day, or the instant.
 */
import { isIsoDate } from './bookingSlots.js'
import { addIsoDays } from './onlineBooking.js'
import { hasPermission } from './rbac.js'
import { instantToWallClock, isTimeZone } from './wallClock.js'

/** How many days ahead the person and the administrator are told that the access ends. */
export const ACCESS_END_NOTICE_DAYS = 7

/** The facility's calendar day at `nowMs`: UTC while the facility has set no zone. */
export function facilityDay(timeZone: unknown, nowMs: number): string {
  return instantToWallClock(nowMs, isTimeZone(timeZone) ? timeZone : 'UTC').slice(0, 10)
}

/** `open`: no end, or not within the notice; `ending`: within it; `ended`: past the last day. */
export type AccessEndState = 'open' | 'ending' | 'ended'

/**
 * Where an account stands on `today` against its last day. A value that is not a calendar day
 * reads as ended: the write paths refuse one, so meeting it means something is wrong, and a closed
 * door is the safe way to be wrong.
 */
export function accessEndState(endsOn: string | null | undefined, today: string): AccessEndState {
  if (endsOn == null) return 'open'
  if (!isIsoDate(endsOn) || endsOn < today) return 'ended'
  return endsOn <= addIsoDays(today, ACCESS_END_NOTICE_DAYS) ? 'ending' : 'open'
}

const DAY_MS = 86_400_000

/**
 * True when an account went unused for longer than the facility allows (ADR 0004).
 *
 * @param account.role never idle when it manages accounts: someone must stay able to reopen them.
 * @param account.lastActiveMs the last instant the account counts as used, or null when whoever
 * asks has no record of one, which says nothing about the account.
 * @param inactiveDays `SiteSecuritySettings.inactiveAccountDays`; 0 turns the rule off.
 */
export function isAccountIdle(
  account: { role: string; lastActiveMs: number | null },
  inactiveDays: number,
  nowMs: number,
): boolean {
  if (inactiveDays <= 0 || account.lastActiveMs === null) return false
  if (hasPermission(account.role, 'user:manage')) return false
  return nowMs - account.lastActiveMs > inactiveDays * DAY_MS
}
