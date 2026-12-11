import { useCallback } from 'react'
import type { StaffBooking } from '@kenelafia/api-contract'
import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import { listPendingBookings } from '@/booking/attach'
import { useLoadable } from '@/ui/common/useLoadable'
import { S } from '@/i18n'

const NONE: readonly StaffBooking[] = []

/** One sentence for any failure: the desk needs to know the list is missing, not why. */
function describePendingError(): string {
  return S.booking.pendingUnreadable
}

/**
 * The server's online bookings still waiting for a chart, for someone who may attach them:
 * the agenda shows them in the day, and every booking form counts them as taken. Empty for a role
 * that cannot write appointments, and while offline — the bookings then wait on the server, and
 * the agenda shows what this workstation holds.
 */
export function usePendingBookings(
  rt: AppRuntime,
  session: Session,
  /** `false` until the list is needed — a booking form not open yet asks the server nothing. */
  enabled = true,
): { pending: readonly StaffBooking[]; reload: () => Promise<void>; loadError: string | null } {
  const ask = enabled && sessionCan(session, 'appointment:write')
  const siteId = session.ctx.siteId
  const load = useCallback(
    async (): Promise<readonly StaffBooking[]> => (ask ? listPendingBookings(rt, siteId) : NONE),
    [rt, ask, siteId],
  )
  const { data, reload, loadError } = useLoadable(load, {
    fallbackMessage: S.booking.pendingUnreadable,
    describeError: describePendingError,
  })
  return { pending: data ?? NONE, reload, loadError }
}
