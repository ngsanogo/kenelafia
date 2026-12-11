/**
 * From the second no-show, agenda may bar the phone from online booking.
 * The bar is a keyed digest on the server; the public page then refuses that number.
 */
import type { AppRuntime } from '@/app/runtime'
import { createSyncFetch } from '@/sync/config'
import { listPatientAppointments } from '@/repo/appointments'

export const NO_SHOWS_BEFORE_BLOCK = 2

export async function noShowCount(rt: AppRuntime, patientId: string): Promise<number> {
  const appointments = await listPatientAppointments(rt.db, rt.repos, patientId)
  return appointments.filter((a) => a.status === 'no-show').length
}

/** Throws when the server refused or is away. */
export async function setOnlineBookingBlock(
  siteId: string,
  phone: string,
  blocked: boolean,
): Promise<void> {
  const res = await createSyncFetch({ siteId })('/api/v1/facility/booking-blocks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, blocked }),
  })
  if (!res.ok) throw new Error(`booking-blocks ${res.status}`)
}
