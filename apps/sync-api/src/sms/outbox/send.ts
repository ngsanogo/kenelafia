import type pg from 'pg'
import { instantToWallClock, renderSms, smsLength, toGsm7, type SmsKind } from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../../config.js'
import { decryptField } from '../../crypto/payloadCrypto.js'
import { withTenant } from '../../db/db.js'
import { errorName, log } from '../../runtime/observability.js'
import { smsConfig, type SmsGateway } from '../gateway.js'
import { chartContacts } from './chartContacts.js'
import { LATE_AFTER_MINUTES, RETRY_MINUTES, SEND_BATCH, sealedNumber, type SiteSms } from './shared.js'

interface DueRow {
  id: string
  kind: SmsKind
  booking_id: string | null
  appointment_id: string | null
  appointment_start: string | null
  practitioner_id: string | null
  offer_start: string | null
  planned_for: Date
  to_enc: string
  phone_hash: string
  attempts: number
  /** The patient whose chart the text was planned from; `null` for a booking's or a test. */
  chart_patient_id: string | null
}

/** Why a due message must not leave, or `null` when it may. */
async function stale(
  client: pg.PoolClient,
  siteId: string,
  row: DueRow,
): Promise<'changed' | 'opted_out' | null> {
  const optedOut = await client.query(
    `SELECT 1 FROM phone_rules WHERE site_id = $1 AND phone_hash = $2 AND rule = 'opt_out'`,
    [siteId, row.phone_hash],
  )
  if ((optedOut.rowCount ?? 0) > 0) return 'opted_out'
  if (row.kind === 'test' || row.kind === 'recall') return null
  if (row.kind === 'offer') {
    const asked = await client.query(
      `SELECT 1 FROM online_bookings WHERE site_id = $1 AND id = $2 AND earlier_wanted_at IS NOT NULL`,
      [siteId, row.booking_id],
    )
    if ((asked.rowCount ?? 0) === 0) return 'changed'
  }
  if (row.appointment_id) {
    const index = await client.query(
      `SELECT 1 FROM agenda_index
        WHERE site_id = $1 AND entity_type = 'Appointment' AND entity_id = $2
          AND NOT deleted AND status = 'booked' AND start_wall = $3
          AND NOT EXISTS (SELECT 1 FROM patient_actions p
                           WHERE p.site_id = $1 AND p.appointment_id = $2 AND p.status IN ('pending', 'claimed'))`,
      [siteId, row.appointment_id, row.appointment_start],
    )
    return (index.rowCount ?? 0) > 0 ? null : 'changed'
  }
  if (row.booking_id) {
    const booking = await client.query(
      `SELECT 1 FROM online_bookings
        WHERE site_id = $1 AND id = $2 AND scheduled_start = $3
          AND (status = 'booked' OR ($4 <> 'offer' AND status = 'claimed')
               OR ($4 = 'confirmation' AND status = 'imported'))`,
      [siteId, row.booking_id, row.appointment_start, row.kind],
    )
    return (booking.rowCount ?? 0) > 0 ? null : 'changed'
  }
  return 'changed'
}

/** Sends to the number the chart holds now, where it was corrected since the text was planned. */
async function readdress(
  client: pg.PoolClient,
  site: SiteSms,
  row: DueRow,
  phone: string,
): Promise<void> {
  const number = sealedNumber(site, phone)
  if (!number || number.hash === row.phone_hash) return
  row.phone_hash = number.hash
  row.to_enc = number.toEnc
  await client.query(
    `UPDATE sms_messages SET to_enc = $3, phone_hash = $4 WHERE site_id = $1 AND id = $2`,
    [site.siteId, row.id, number.toEnc, number.hash],
  )
}

async function balanceOf(client: pg.PoolClient, siteId: string): Promise<number> {
  const { rows } = await client.query<{ balance: number }>(
    `SELECT COALESCE(SUM(delta), 0)::int AS balance FROM sms_credit_ledger WHERE site_id = $1`,
    [siteId],
  )
  return rows[0]?.balance ?? 0
}

/** The text of one message, rendered now from the facility's template. */
async function textOf(
  client: pg.PoolClient,
  site: SiteSms,
  row: DueRow,
  webOrigin: string,
): Promise<string> {
  if (row.kind === 'recall') {
    return toGsm7(
      renderSms(site.settings.recall ?? site.settings.reminder, {
        site: site.siteName,
        link: `${webOrigin}/rdv/${encodeURIComponent(site.siteId)}`,
      }),
    )
  }
  const start =
    row.offer_start ??
    row.appointment_start ??
    instantToWallClock(Date.now() + 86_400_000, site.timeZone).slice(0, 11) + '09:00:00'
  let clinician = ''
  if (row.practitioner_id) {
    const { rows } = await client.query<{ name: string }>(
      `SELECT name FROM facility_users WHERE site_id = $1 AND user_id = $2`,
      [site.siteId, row.practitioner_id],
    )
    clinician = rows[0]?.name ?? ''
  }
  const { rows: links } = await client.query<{
    manage_token_enc: string | null
    confirmation_code: string
  }>(
    `SELECT manage_token_enc, confirmation_code FROM online_bookings
      WHERE site_id = $1 AND (id = $2::uuid OR appointment_id = $3::uuid) AND manage_token_enc IS NOT NULL
      LIMIT 1`,
    [site.siteId, row.booking_id, row.appointment_id],
  )
  const token = links[0]?.manage_token_enc
    ? decryptField(requirePayloadKeyring(), site.siteId, links[0].manage_token_enc)
    : null
  const link = token ? `${webOrigin}/r/${token}` : ''
  const template =
    row.kind === 'reminder'
      ? site.settings.reminder
      : row.kind === 'offer'
        ? (site.settings.offer ?? site.settings.reminder)
        : site.settings.confirmation
  return toGsm7(
    renderSms(template, {
      site: site.siteName,
      date: `${start.slice(8, 10)}/${start.slice(5, 7)}`,
      time: start.slice(11, 16),
      clinician,
      link,
      code: links[0]?.confirmation_code ?? '',
    }),
  )
}

interface Claimed {
  id: string
  to: string
  text: string
  segments: number
  attempts: number
}

/** Take this site's due messages: drop the stale, refuse without credit, debit and mark the rest. */
async function claimDue(
  pool: pg.Pool,
  site: SiteSms,
  webOrigin: string,
  onlyId?: string,
): Promise<Claimed[]> {
  return withTenant(pool, site.siteId, async (client) => {
    const { rows } = await client.query<DueRow>(
      `SELECT id::text AS id, kind, booking_id::text AS booking_id, appointment_id::text AS appointment_id,
              appointment_start, practitioner_id::text AS practitioner_id, offer_start, planned_for,
              to_enc, phone_hash, attempts,
              CASE WHEN booking_id IS NULL THEN COALESCE(subject_id, (
                SELECT i.subject_id FROM agenda_index i
                 WHERE i.site_id = sms_messages.site_id AND i.entity_type = 'Appointment'
                   AND i.entity_id = sms_messages.appointment_id)) END AS chart_patient_id
         FROM sms_messages
        WHERE site_id = $1 AND status = 'planned' AND planned_for <= now()
          AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          AND ($2::uuid IS NULL OR id = $2::uuid)
        ORDER BY planned_for
        LIMIT ${SEND_BATCH}
        FOR UPDATE SKIP LOCKED`,
      [site.siteId, onlyId ?? null],
    )
    const keyring = requirePayloadKeyring()
    const claimed: Claimed[] = []
    const contacts = await chartContacts(
      client,
      site.siteId,
      rows.flatMap((row) => row.chart_patient_id ?? []),
    )
    let balance = await balanceOf(client, site.siteId)
    for (const row of rows) {
      const close = (status: 'cancelled' | 'suppressed', reason: string) =>
        client.query(
          `UPDATE sms_messages SET status = $3, suppression = $4 WHERE site_id = $1 AND id = $2`,
          [site.siteId, row.id, status, reason],
        )
      const late =
        row.kind === 'reminder' && row.planned_for.getTime() < Date.now() - LATE_AFTER_MINUTES * 60_000
      if (row.chart_patient_id) {
        const { consents, phone } = contacts.of(row.chart_patient_id)
        if (!consents || !phone) {
          await close('cancelled', 'changed')
          continue
        }
        await readdress(client, site, row, phone)
      }
      const why = late ? 'changed' : await stale(client, site.siteId, row)
      if (why) {
        await close(why === 'changed' ? 'cancelled' : 'suppressed', why)
        continue
      }
      const to = decryptField(keyring, site.siteId, row.to_enc)
      if (!to) {
        await close('cancelled', 'changed')
        continue
      }
      const text = await textOf(client, site, row, webOrigin)
      const { segments } = smsLength(text)
      if (balance < segments) {
        await close('suppressed', 'no_credit')
        continue
      }
      balance -= segments
      await client.query(
        `INSERT INTO sms_credit_ledger (site_id, delta, reason, message_id) VALUES ($1, $2, 'send', $3)`,
        [site.siteId, -segments, row.id],
      )
      await client.query(
        `UPDATE sms_messages SET status = 'sending', segments = $3, attempts = attempts + 1
          WHERE site_id = $1 AND id = $2`,
        [site.siteId, row.id, segments],
      )
      claimed.push({ id: row.id, to, text, segments, attempts: row.attempts + 1 })
    }
    return claimed
  })
}

async function settle(
  pool: pg.Pool,
  siteId: string,
  message: Claimed,
  result: Awaited<ReturnType<SmsGateway['send']>>,
) {
  await withTenant(pool, siteId, async (client) => {
    if (result.ok) {
      await client.query(
        `UPDATE sms_messages SET status = 'sent', sent_at = now(), provider_id = $3 WHERE site_id = $1 AND id = $2`,
        [siteId, message.id, result.providerId ?? null],
      )
      return
    }
    await client.query(
      `INSERT INTO sms_credit_ledger (site_id, delta, reason, message_id) VALUES ($1, $2, 'refund', $3)`,
      [siteId, message.segments, message.id],
    )
    const delay = RETRY_MINUTES[message.attempts - 1]
    if (result.retry && delay !== undefined) {
      await client.query(
        `UPDATE sms_messages SET status = 'planned', next_attempt_at = now() + make_interval(mins => $3)
          WHERE site_id = $1 AND id = $2`,
        [siteId, message.id, delay],
      )
    } else {
      await client.query(`UPDATE sms_messages SET status = 'failed' WHERE site_id = $1 AND id = $2`, [
        siteId,
        message.id,
      ])
    }
  })
}

/** Send due rows (or one id); per-message gateway errors do not throw. */
export async function sendDue(pool: pg.Pool, site: SiteSms, onlyId?: string): Promise<number> {
  const { gateway, webOrigin } = smsConfig()
  if (!gateway || !webOrigin) return 0
  const claimed = await claimDue(pool, site, webOrigin, onlyId)
  let sent = 0
  for (const message of claimed) {
    let result: Awaited<ReturnType<SmsGateway['send']>>
    try {
      result = await gateway.send({
        siteId: site.siteId,
        messageId: message.id,
        to: message.to,
        text: message.text,
      })
    } catch (err) {
      log('warn', 'sms_send_failed', { site: site.siteId, message: message.id, error: errorName(err) })
      result = { ok: false, retry: true }
    }
    await settle(pool, site.siteId, message, result)
    if (result.ok) sent += 1
  }
  return sent
}
