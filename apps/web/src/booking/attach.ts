/**
 * A public booking is not a chart yet.
 * Desk attaches to an existing chart or creates one; shared phone is a hint, never a merge.
 * Server claims hand the booking to one desk at a time.
 */
import type { StaffBooking } from '@kenelafia/api-contract'
import type { VisitMotive } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { createSyncFetch, loadSyncToken } from '@/sync/config'
import { bookingAppointmentId, materializeBooking, type BookingChart } from './materialize'

export class AttachError extends Error {
  constructor(readonly code: 'taken' | 'failed') {
    super(code)
    this.name = 'AttachError'
  }
}

function isStaffBooking(value: unknown): value is StaffBooking {
  if (!value || typeof value !== 'object') return false
  const row = value as StaffBooking
  return (
    typeof row.id === 'string' &&
    typeof row.practitionerId === 'string' &&
    typeof row.start === 'string' &&
    typeof row.end === 'string' &&
    typeof row.confirmationCode === 'string' &&
    !!row.identity &&
    typeof row.identity.family === 'string' &&
    typeof row.identity.given === 'string'
  )
}

async function postBooking(
  siteId: string,
  id: string,
  action: 'claim' | 'release' | 'import',
  body?: { appointmentId: string },
): Promise<Response> {
  const fetchFn = createSyncFetch({ siteId })
  return fetchFn(`/api/v1/facility/online-bookings/${id}/${action}`, {
    method: 'POST',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
}

/**
 * Close a booking already materialised here. Retry import under a fresh claim after a lost claim —
 * the appointment exists; do not create a second chart.
 */
async function acknowledge(siteId: string, id: string, appointmentId: string): Promise<void> {
  const body = { appointmentId }
  const marked = await postBooking(siteId, id, 'import', body)
  if (marked.ok || marked.status === 409) return
  const claim = await postBooking(siteId, id, 'claim')
  if (!claim.ok) return
  await postBooking(siteId, id, 'import', body)
}

/** Server refused the waiting-bookings list (expired session, fault). */
export class PendingBookingsRefusedError extends Error {
  constructor(readonly status: number) {
    super(`online bookings refused (${status})`)
    this.name = 'PendingBookingsRefusedError'
  }
}

/**
 * Waiting bookings; ones already attached here are re-acknowledged and omitted.
 * Offline → empty list (bookings stay on the server).
 */
export async function listPendingBookings(rt: AppRuntime, siteId: string): Promise<StaffBooking[]> {
  // Not enrolled: no online bookings to read.
  if (!loadSyncToken(siteId)) return []
  const fetchFn = createSyncFetch({ siteId })
  let res: Response
  try {
    res = await fetchFn('/api/v1/facility/online-bookings')
  } catch {
    return []
  }
  // Refusal is not "no booking" — desk must know the list is missing.
  if (!res.ok) throw new PendingBookingsRefusedError(res.status)
  const rows = ((await res.json()) as { bookings?: unknown[] }).bookings ?? []
  const pending: StaffBooking[] = []
  for (const row of rows) {
    if (!isStaffBooking(row)) continue
    const appointmentId = await bookingAppointmentId(row.id)
    if (await rt.repos.appointments.get(appointmentId)) {
      await acknowledge(siteId, row.id, appointmentId).catch(() => undefined)
      continue
    }
    pending.push(row)
  }
  return pending.sort((a, b) => a.start.localeCompare(b.start))
}

export async function attachPending(
  rt: AppRuntime,
  session: Session,
  siteId: string,
  booking: StaffBooking,
  chart: BookingChart,
  motives: readonly VisitMotive[],
): Promise<void> {
  const claim = await postBooking(siteId, booking.id, 'claim')
  if (claim.status === 409) throw new AttachError('taken')
  if (!claim.ok) throw new AttachError('failed')

  let appointmentId: string
  try {
    ;({ appointmentId } = await materializeBooking(rt, session, booking, chart, motives))
  } catch {
    await postBooking(siteId, booking.id, 'release').catch(() => undefined)
    throw new AttachError('failed')
  }
  try {
    await acknowledge(siteId, booking.id, appointmentId)
  } catch {
    // Local appointment stands; next list re-acknowledges.
  }
}
