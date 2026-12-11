/**
 * Retention for the outbound event log.
 *
 * `facility_outbound_events` is a notification log — ids and times, never the record itself — and
 * nothing bounded it: every booking, request and erasure of every facility accumulated forever,
 * including the patient ids `subject.erased` carries. Thirty days is a fixed window rather than an
 * operator knob because nothing clinical or legal depends on these rows: the feed exists so a
 * receiver can catch up after an outage, and a receiver that has not polled for a month re-reads
 * the source of truth (the data feed), not this log. Unlike the PHI sweeps, there is therefore no
 * authorisation to wait for (`retentionAuthorization.ts` guards destruction of the record itself).
 */
import type pg from 'pg'

export const OUTBOUND_EVENT_RETENTION_DAYS = 30

/** Delete one site's events older than the window. Runs under that site's tenant transaction. */
export async function purgeOldIntegrationEvents(
  client: pg.PoolClient,
  siteId: string,
  now: Date,
): Promise<number> {
  const res = await client.query(
    `DELETE FROM facility_outbound_events
      WHERE site_id = $1
        AND created_at < $2::timestamptz - make_interval(days => $3)`,
    [siteId, now.toISOString(), OUTBOUND_EVENT_RETENTION_DAYS],
  )
  return res.rowCount ?? 0
}
