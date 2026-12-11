/**
 * Retention for what online booking keeps on the server.
 *
 * A booking holds the name and phone number a patient typed. Once its time has passed by a month
 * nobody needs it: an attached booking lives on in the chart, and one never attached — a cancelled
 * booking, a patient who did not come — has nothing left to do. The manage link stops opening at
 * the same moment, and a patient's change is kept a month after the desk decided it, as the record
 * of what was asked. A fixed window, like the outbound event log's: nothing clinical depends on
 * these rows. The legal window is still to confirm (`docs/compliance/retention-policy.md`).
 */
import type pg from 'pg'

const ONLINE_BOOKING_RETENTION_DAYS = 30

/** Delete one site's bookings and decided changes past the window, under its tenant transaction. */
export async function purgeOldBookings(
  client: pg.PoolClient,
  siteId: string,
  now: Date,
): Promise<number> {
  // Booking times are the facility's wall clock; a day of zone offset is nothing against a month.
  const cutoff = new Date(now.getTime() - ONLINE_BOOKING_RETENTION_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 19)
  const bookings = await client.query(
    `DELETE FROM online_bookings WHERE site_id = $1 AND scheduled_end < $2`,
    [siteId, cutoff],
  )
  const actions = await client.query(
    `DELETE FROM patient_actions
      WHERE site_id = $1
        AND (decided_at < $2::timestamptz - make_interval(days => $3)
             OR created_at < $2::timestamptz - make_interval(days => $3 * 3))`,
    [siteId, now.toISOString(), ONLINE_BOOKING_RETENTION_DAYS],
  )
  // The message journal, with the numbers it holds, a quarter after each message.
  const messages = await client.query(
    `DELETE FROM sms_messages
      WHERE site_id = $1 AND planned_for < $2::timestamptz - make_interval(days => $3 * 3)`,
    [siteId, now.toISOString(), ONLINE_BOOKING_RETENTION_DAYS],
  )
  return (bookings.rowCount ?? 0) + (actions.rowCount ?? 0) + (messages.rowCount ?? 0)
}

/** Manage links past their expiry, every facility at once: the table is control plane. */
export async function purgeExpiredManageLinks(pool: pg.Pool, now: Date): Promise<number> {
  const res = await pool.query(`DELETE FROM manage_links WHERE expires_at < $1`, [now.toISOString()])
  return res.rowCount ?? 0
}
