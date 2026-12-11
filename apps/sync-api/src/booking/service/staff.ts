/**
 * Desk-side booking claims, import acknowledgement and phone blocks.
 */
import type pg from 'pg'
import { isCallingCode, parseBookingIdentity, type StaffBooking } from '@kenelafia/api-contract'
import { withTenant } from '../../db/db.js'
import { requirePayloadKeyring } from '../../config.js'
import { decryptField } from '../../crypto/payloadCrypto.js'
import { emitIntegrationEvent } from '../../integrations/service.js'
import { phoneDigest } from '../../sms/outbox.js'
import type { Fail } from './site.js'

/**
 * Bookings still waiting for a chart, plus this device's own unexpired claim.
 * Another device's live claim stays hidden: that desk is attaching it.
 * An expired claim is listed again so the next desk can take it.
 */
export async function listStaffBookings(
  pool: pg.Pool,
  siteId: string,
  deviceId: string,
): Promise<StaffBooking[]> {
  const keyring = requirePayloadKeyring()
  return withTenant(pool, siteId, async (client) => {
    const { rows } = await client.query<{
      id: string
      practitioner_user_id: string
      scheduled_start: string
      scheduled_end: string
      confirmation_code: string
      identity_enc: string
      motive_id: string | null
      returning_patient: boolean
      sms_reminders: boolean
    }>(
      `SELECT id, practitioner_user_id, scheduled_start, scheduled_end, confirmation_code, identity_enc,
              motive_id::text AS motive_id, returning_patient, sms_reminders
         FROM online_bookings
        WHERE site_id = $1
          AND status IN ('booked', 'claimed')
          AND (
            status = 'booked'
            OR claimed_until < now()
            OR claimed_by = $2
          )
        ORDER BY scheduled_start`,
      [siteId, deviceId],
    )
    const out: StaffBooking[] = []
    for (const row of rows) {
      const clear = decryptField(keyring, siteId, row.identity_enc)
      const parsed = parseBookingIdentity(clear ? JSON.parse(clear) : undefined)
      if (!parsed.ok) continue
      out.push({
        id: row.id,
        practitionerId: row.practitioner_user_id,
        ...(row.motive_id ? { motiveId: row.motive_id } : {}),
        start: row.scheduled_start,
        end: row.scheduled_end,
        confirmationCode: row.confirmation_code,
        returning: row.returning_patient,
        smsReminders: row.sms_reminders,
        identity: parsed.value,
      })
    }
    return out
  })
}

/**
 * One workstation takes the booking. A second device is refused until the claim
 * expires or the holder releases it. The same device may refresh its own claim.
 * Two minutes is long enough to write the chart and short enough that a crashed
 * desk does not hide the booking for the rest of the morning.
 */
export async function claimBooking(
  pool: pg.Pool,
  siteId: string,
  bookingId: string,
  deviceId: string,
): Promise<{ ok: true } | Fail> {
  const updated = await withTenant(pool, siteId, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE online_bookings
          SET status = 'claimed',
              claimed_by = $3,
              claimed_until = now() + interval '2 minutes'
        WHERE site_id = $1
          AND id = $2
          AND (
            status = 'booked'
            OR (status = 'claimed' AND (claimed_until < now() OR claimed_by = $3))
          )`,
      [siteId, bookingId, deviceId],
    )
    return rowCount ?? 0
  })
  if (updated === 0) return { ok: false, code: 'booking.unavailable' }
  return { ok: true }
}

/** Give the booking back when the chart write failed. Only the holder may release. */
export async function releaseBookingClaim(
  pool: pg.Pool,
  siteId: string,
  bookingId: string,
  deviceId: string,
): Promise<{ ok: true } | Fail> {
  const updated = await withTenant(pool, siteId, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE online_bookings
          SET status = 'booked', claimed_by = NULL, claimed_until = NULL
        WHERE site_id = $1 AND id = $2 AND status = 'claimed' AND claimed_by = $3`,
      [siteId, bookingId, deviceId],
    )
    return rowCount ?? 0
  })
  if (updated === 0) return { ok: false, code: 'booking.unavailable' }
  return { ok: true }
}

/**
 * The chart exists on the workstation that holds the claim. Import is that
 * acknowledgement: a device that did not claim cannot close the row. From here the
 * slot is held by the appointment the import created (`busyOn`), not by this row.
 */
export async function markBookingImported(
  pool: pg.Pool,
  siteId: string,
  bookingId: string,
  deviceId: string,
  /** The appointment the desk created, when the workstation names it — see `busyOn`. */
  appointmentId?: string,
): Promise<{ ok: true } | Fail> {
  const updated = await withTenant(pool, siteId, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE online_bookings
          SET status = 'imported', claimed_until = NULL, appointment_id = $4
        WHERE site_id = $1
          AND id = $2
          AND status = 'claimed'
          AND claimed_by = $3
          AND claimed_until >= now()`,
      [siteId, bookingId, deviceId, appointmentId ?? null],
    )
    return rowCount ?? 0
  })
  if (updated === 0) return { ok: false, code: 'booking.unavailable' }
  await emitIntegrationEvent(pool, siteId, 'booking.imported', { bookingId })
  return { ok: true }
}

/** Bar a number from online booking, or lift the bar. */
export async function setBookingBlock(
  pool: pg.Pool,
  siteId: string,
  phone: string,
  blocked: boolean,
): Promise<void> {
  const { rows } = await pool.query<{ config: unknown }>(`SELECT config FROM sites WHERE id = $1`, [
    siteId,
  ])
  const callingCode = (rows[0]?.config as { callingCode?: unknown } | null)?.callingCode
  const digest = phoneDigest(siteId, phone, isCallingCode(callingCode) ? callingCode : undefined)
  await withTenant(pool, siteId, (client) =>
    blocked
      ? client.query(
          `INSERT INTO phone_rules (site_id, phone_hash, rule) VALUES ($1, $2, 'booking_block') ON CONFLICT DO NOTHING`,
          [siteId, digest],
        )
      : client.query(
          `DELETE FROM phone_rules WHERE site_id = $1 AND phone_hash = $2 AND rule = 'booking_block'`,
          [siteId, digest],
        ),
  )
}
