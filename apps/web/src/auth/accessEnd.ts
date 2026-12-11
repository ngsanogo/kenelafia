import { accessEndState, facilityDay, type AccessEndState } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { todayLocalIso } from '@/core/clock'

/**
 * The facility's calendar day as this workstation reads it: on the facility's zone once it is set,
 * as the server does; before that, on the workstation's own, which sits in the facility.
 */
export function facilityToday(
  site: Pick<SiteSingleton, 'timeZone'> | null | undefined,
  nowMs: number = Date.now(),
): string {
  return site?.timeZone ? facilityDay(site.timeZone, nowMs) : todayLocalIso()
}

/** Where `user` stands against their last day on `today`. */
export function userAccessEnd(user: Pick<User, 'accessEndsOn'>, today: string): AccessEndState {
  return accessEndState(user.accessEndsOn, today)
}
