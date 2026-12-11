/**
 * Public booking: hold a free slot, write the row, manage link and confirmation SMS.
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  PENDING_BOOKINGS_PER_PHONE,
  bookingWindow,
  phoneKey,
  type AcceptedBooking,
  type BookingRequest,
  wallClockToInstant,
} from '@kenelafia/api-contract'
import { asTenant, isUniqueViolation, withTransaction } from '../../db/db.js'
import { requirePayloadKeyring } from '../../config.js'
import { encryptField, keyedDigest } from '../../crypto/payloadCrypto.js'
import { emitIntegrationEvent } from '../../integrations/service.js'
import { readBookingSetup } from '../catalog.js'
import { phoneDigest, planConfirmation, sendDue, siteSmsOf } from '../../sms/outbox.js'
import { ownsProfile } from '../../ecosystem/profiles.js'
import { errorName, log } from '../../runtime/observability.js'
import { choiceOf, holdFreeSlot } from './availability.js'
import { bookingRules, publicSite, type Fail, type SiteRow } from './site.js'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** How long after its time a manage link still opens the appointment. */
const MANAGE_LINK_DAYS_AFTER = 30

function confirmationCode(): string {
  let out = ''
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return out
}

/** A manage link's secret: what the patient holds, and what the server keeps of it. */
function newManageLink(): { token: string; hash: string } {
  const token = randomBytes(16).toString('base64url')
  return { token, hash: manageLinkHash(token) }
}

export function manageLinkHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** A manage link opens its appointment until a month after it. */
export function manageLinkExpiry(end: string, timeZone: string): Date {
  return new Date(wallClockToInstant(end, timeZone) + MANAGE_LINK_DAYS_AFTER * 24 * 60 * 60 * 1000)
}

/**
 * Send a booking's confirmation now rather than at the sender's next pass. The booking
 * is committed: a gateway that fails leaves the message planned for the next pass, and nothing here
 * reaches the patient's answer.
 */
export async function sendConfirmation(
  pool: pg.Pool,
  site: SiteRow,
  messageId: string | null,
): Promise<void> {
  const sms = messageId ? siteSmsOf(site) : null
  if (!sms || !messageId) return
  try {
    await sendDue(pool, sms, messageId)
  } catch (err) {
    log('warn', 'sms_confirmation_deferred', {
      site: site.id,
      message: messageId,
      error: errorName(err),
    })
  }
}

export async function publicBook(
  pool: pg.Pool,
  siteId: string,
  request: BookingRequest,
  /** The account signed in on the page, which the booking then belongs to. */
  personId: string | null = null,
): Promise<{ ok: true; body: AcceptedBooking } | Fail> {
  const found = await publicSite(pool, siteId)
  if (!found.ok) return found
  const { site } = found
  const rules = bookingRules(site)
  if (!rules.ok) return rules
  if (!rules.policy.enabled) return { ok: false, code: 'booking.closed' }
  const window = bookingWindow(rules.policy, rules.now)
  const date = request.start.slice(0, 10)
  if (date < window.today || date > window.lastDate) return { ok: false, code: 'booking.unavailable' }

  // A booking names one of the account's people only from that account.
  if (request.profileId && !(personId && (await ownsProfile(pool, personId, request.profileId)))) {
    return { ok: false, code: 'ecosystem.profile_not_found' }
  }

  const keyring = requirePayloadKeyring()
  const identityEnc = encryptField(keyring, site.id, JSON.stringify(request.identity))
  if (!identityEnc) return { ok: false, code: 'validation.failed' }
  const phoneHash = keyedDigest(
    keyring,
    site.id,
    'booking-phone',
    phoneKey(request.identity.phone, rules.callingCode),
  )

  // A unique-violation aborts the Postgres transaction, so a second insert in the SAME
  // transaction would fail for that reason alone. A confirmation-code collision (32^8) retries
  // the whole transaction once. A slot collision is the answer, not a retry. The booking and its
  // manage link commit together: the link's table is control plane, written as the owner.
  /** Under the tenant role: check the request against the facility's rules, then book. */
  const bookUnderTenant = async (client: pg.PoolClient) => {
    const setup = await readBookingSetup(client, site.id)
    const chosen = choiceOf(setup, request.motiveId, request.clinicianId, request.returning)
    if (!chosen.ok) return chosen
    const { motive, clinicians } = chosen.choice

    const blocked = await client.query(
      `SELECT 1 FROM phone_rules WHERE site_id = $1 AND phone_hash = $2 AND rule = 'booking_block'`,
      [site.id, phoneDigest(site.id, request.identity.phone, rules.callingCode)],
    )
    if ((blocked.rowCount ?? 0) > 0) return { ok: false as const, code: 'booking.blocked' as const }

    const pending = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM online_bookings
            WHERE site_id = $1 AND phone_hash = $2
              AND status IN ('booked', 'claimed') AND scheduled_start >= $3`,
      [site.id, phoneHash, rules.now],
    )
    if ((pending.rows[0]?.n ?? 0) >= PENDING_BOOKINGS_PER_PHONE) {
      return { ok: false as const, code: 'booking.too_many_pending' as const }
    }

    // Each clinician who could take the time, in the catalog's order, is held then checked
    // again: the first one still free gets the booking. The order is the same for every
    // request, so two requests never wait on each other's locks in a cycle.
    for (const clinician of clinicians) {
      const agenda = setup.agendas.get(clinician.id)
      if (!agenda) continue
      const slot = await holdFreeSlot(client, site.id, {
        agenda,
        motive,
        start: request.start,
        earliest: window.earliest,
      })
      if (!slot) continue
      const bookingId = randomUUID()
      await client.query(
        `INSERT INTO online_bookings
               (id, site_id, practitioner_user_id, scheduled_start, scheduled_end, status,
                confirmation_code, identity_enc, motive_id, phone_hash, returning_patient, sms_reminders,
                manage_token_enc)
             VALUES ($1, $2, $3, $4, $5, 'booked', $6, $7, $8, $9, $10, $11, $12)`,
        [
          bookingId,
          site.id,
          clinician.id,
          slot.start,
          slot.end,
          code,
          identityEnc,
          motive.id,
          phoneHash,
          request.returning,
          request.smsReminders,
          encryptField(keyring, site.id, link.token),
        ],
      )
      // The confirmation answers the booking the person just made with their number, so it leaves
      // whenever the facility texts patients; only the reminders wait for their consent.
      const sms = siteSmsOf(site)
      const confirmationId = sms
        ? await planConfirmation(client, sms, {
            id: bookingId,
            start: slot.start,
            practitionerId: clinician.id,
            phone: request.identity.phone,
          })
        : null
      return {
        ok: true as const,
        body: {
          confirmationCode: code,
          start: slot.start,
          end: slot.end,
          clinicianName: clinician.name,
          motiveLabel: motive.label,
          ...(motive.instructions ? { instructions: motive.instructions } : {}),
        },
        event: { bookingId, practitionerUserId: clinician.id, start: slot.start },
        confirmationId,
      }
    }
    return { ok: false as const, code: 'booking.slot_taken' as const }
  }

  let code = confirmationCode()
  const link = newManageLink()
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await withTransaction(pool, async (owner) => {
        const booked = await asTenant(owner, site.id, (client) => bookUnderTenant(client))
        if (booked.ok && personId) {
          // A profile removed meanwhile leaves the booking in the account, under no name.
          await owner.query(
            `INSERT INTO person_bookings (person_id, site_id, booking_id, profile_id)
             VALUES ($1, $2, $3, (SELECT id FROM person_profiles WHERE id = $4::uuid AND person_id = $1))`,
            [personId, site.id, booked.event.bookingId, request.profileId ?? null],
          )
        }
        if (booked.ok) {
          await owner.query(
            `INSERT INTO manage_links (token_hash, site_id, booking_id, expires_at)
             VALUES ($1, $2, $3, $4)`,
            [
              link.hash,
              site.id,
              booked.event.bookingId,
              manageLinkExpiry(booked.body.end, rules.timeZone),
            ],
          )
        }
        return booked
      })
      if (result.ok) {
        // Awaited, and safe to await: `emitIntegrationEvent` never rejects. The booking
        // is already committed; a failure to record its event is logged there and goes no further.
        await emitIntegrationEvent(pool, site.id, 'booking.created', result.event)
        await sendConfirmation(pool, site, result.confirmationId)
        return { ok: true, body: { ...result.body, manageToken: link.token } }
      }
      return result
    } catch (err) {
      if (isUniqueViolation(err, 'online_bookings_slot_unique')) {
        return { ok: false, code: 'booking.slot_taken' }
      }
      // Only a confirmation-code collision earns the retry; any other duplicate is a real fault.
      if (!isUniqueViolation(err, 'online_bookings_code_unique')) throw err
      code = confirmationCode()
    }
  }
  return { ok: false, code: 'booking.slot_taken' }
}
