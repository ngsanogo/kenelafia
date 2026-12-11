/**
 * Earlier free times, texted to the patients who asked to hear of one.
 *
 * Every five minutes, for each facility that texts offers, each booking whose patient asked is
 * read as it stands: still booked, still movable online, no change pending. The earliest time its
 * own clinician has free for its own motive, before its current time, is offered by text when it is
 * earlier than any the patient already knew of — what was free when they asked, then the last time
 * offered — so only a time that freed up is texted; a booking at most every twelve hours, and a
 * freed time to at most three patients, the earliest to have asked first. The text carries the appointment's manage link; the
 * first patient to move takes the time, through that link's own move, under the clinician's lock.
 */
import type pg from 'pg'
import { requirePayloadKeyring } from '../config.js'
import { decryptField } from '../crypto/payloadCrypto.js'
import { withTenant } from '../db/db.js'
import { errorName, log } from '../runtime/observability.js'
import { smsConfig } from '../sms/gateway.js'
import { planOffer, siteSmsOf } from '../sms/outbox.js'
import { readBookingSetup } from './catalog.js'
import { moveChoice, ownTime, refusal, standing } from './manage.js'
import { bookingRules, earliestFree, type SiteRow } from './service.js'

/** How many patients one freed time is offered to. */
const OFFERS_PER_TIME = 3
/** How often one booking may be offered a time, at most. */
const OFFER_INTERVAL_HOURS = 12

function phoneOf(siteId: string, identityEnc: string): string | null {
  const clear = decryptField(requirePayloadKeyring(), siteId, identityEnc)
  const phone = clear ? (JSON.parse(clear) as { phone?: unknown }).phone : undefined
  return typeof phone === 'string' && phone.trim() !== '' ? phone : null
}

/** Offers this facility already texted for one clinician's time, lately. */
async function recentOffers(
  client: pg.PoolClient,
  siteId: string,
  practitionerId: string,
  start: string,
): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM sms_messages
      WHERE site_id = $1 AND kind = 'offer' AND practitioner_id = $2 AND offer_start = $3
        AND created_at > now() - make_interval(hours => $4)`,
    [siteId, practitionerId, start, OFFER_INTERVAL_HOURS],
  )
  return rows[0]?.n ?? 0
}

export async function planSiteOffers(client: pg.PoolClient, site: SiteRow): Promise<number> {
  const sms = siteSmsOf(site)
  const rules = bookingRules(site)
  if (!sms?.settings.offer || !rules.ok || !rules.policy.enabled) return 0
  const { rows } = await client.query<{
    id: string
    identity_enc: string
    earlier_offered_start: string | null
  }>(
    `SELECT id::text AS id, identity_enc, earlier_offered_start FROM online_bookings
      WHERE site_id = $1 AND earlier_wanted_at IS NOT NULL AND status IN ('booked', 'imported')
        AND (earlier_offered_at IS NULL OR earlier_offered_at < now() - make_interval(hours => $2))
      ORDER BY earlier_wanted_at`,
    [site.id, OFFER_INTERVAL_HOURS],
  )
  if (rows.length === 0) return 0
  const setup = await readBookingSetup(client, site.id)
  const offered = new Map<string, number>()
  let planned = 0
  for (const row of rows) {
    const now = await standing(client, site.id, row.id)
    if (!now || refusal(rules, now) !== null) continue
    const choice = await moveChoice(client, site.id, now, setup)
    if (!choice) continue
    const earlier = await earliestFree(client, site.id, {
      setup,
      rules,
      choices: [{ motive: choice.motive, clinicians: [choice.clinician] }],
      before: now.start,
      own: ownTime(now),
    })
    // Only a time earlier than any the patient already knew of: one that freed up.
    if (!earlier || (row.earlier_offered_start !== null && earlier >= row.earlier_offered_start)) {
      continue
    }
    const key = `${now.practitionerId} ${earlier}`
    const already =
      offered.get(key) ?? (await recentOffers(client, site.id, now.practitionerId, earlier))
    if (already >= OFFERS_PER_TIME) continue
    const phone = phoneOf(site.id, row.identity_enc)
    if (!phone) continue
    const id = await planOffer(client, sms, {
      bookingId: row.id,
      ...(now.appointmentId ? { appointmentId: now.appointmentId } : {}),
      start: now.start,
      practitionerId: now.practitionerId,
      offerStart: earlier,
      phone,
    })
    offered.set(key, already + 1)
    await client.query(
      `UPDATE online_bookings SET earlier_offered_start = $3, earlier_offered_at = now()
        WHERE site_id = $1 AND id = $2`,
      [site.id, row.id, earlier],
    )
    if (id) planned += 1
  }
  return planned
}

/** The offers pass: every facility that texts them. One facility's failure does not stop the others. */
export async function planAllOffers(pool: pg.Pool): Promise<number> {
  if (!smsConfig().gateway) return 0
  const { rows } = await pool.query<SiteRow>(
    `SELECT id, name, status, verified_at, config FROM sites
      WHERE status = 'active' AND verified_at IS NOT NULL ORDER BY id`,
  )
  let planned = 0
  const failed: string[] = []
  for (const site of rows) {
    if (!siteSmsOf(site)?.settings.offer) continue
    try {
      planned += await withTenant(pool, site.id, (client) => planSiteOffers(client, site))
    } catch (err) {
      failed.push(site.id)
      log('warn', 'background_job_site_failed', {
        job: 'sms-offers',
        site: site.id,
        error: errorName(err),
      })
    }
  }
  if (failed.length > 0) throw new Error(`sms-offers failed on ${failed.length} site(s)`)
  return planned
}
