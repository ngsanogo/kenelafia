/** SMS journal, credits, test/recalls, receipts, opt-out, background plan/send passes. */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type pg from 'pg'
import {
  maskPhone,
  parseSmsSettings,
  type ProblemCode,
  type SmsJournalEntry,
  type SmsOverview,
  type RecallItem,
  type RecallResult,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../config.js'
import { decryptField, keyedDigest } from '../crypto/payloadCrypto.js'
import { withTenant, withTransaction, asTenant } from '../db/db.js'
import { writePlatformAudit } from '../platform/audit.js'
import { errorName, log } from '../runtime/observability.js'
import { smsConfig } from './gateway.js'
import {
  bookingPhone,
  planAppliedMoves,
  planRecalls,
  planSiteReminders,
  planTest,
  sendDue,
  siteSmsOf,
} from './outbox.js'
import { phoneKey, isCallingCode } from '@kenelafia/api-contract'

type Fail = { ok: false; code: ProblemCode }

interface SiteRow {
  id: string
  name: string
  config: unknown
}

async function activeSites(pool: pg.Pool): Promise<SiteRow[]> {
  const { rows } = await pool.query<SiteRow>(
    `SELECT id, name, config FROM sites WHERE status = 'active' ORDER BY id`,
  )
  return rows
}

async function siteRow(pool: pg.Pool, siteId: string): Promise<SiteRow | undefined> {
  const { rows } = await pool.query<SiteRow>(`SELECT id, name, config FROM sites WHERE id = $1`, [
    siteId,
  ])
  return rows[0]
}

/** Per-site pass; one site's throw fails the job after logging site id. */
async function forEachSendingSite(
  pool: pg.Pool,
  job: string,
  pass: (site: NonNullable<ReturnType<typeof siteSmsOf>>) => Promise<number>,
): Promise<number> {
  if (!smsConfig().gateway) return 0
  let done = 0
  const failed: string[] = []
  for (const row of await activeSites(pool)) {
    const site = siteSmsOf(row)
    if (!site) continue
    try {
      done += await pass(site)
    } catch (err) {
      failed.push(row.id)
      log('warn', 'background_job_site_failed', { job, site: row.id, error: errorName(err) })
    }
  }
  if (failed.length > 0) throw new Error(`${job} failed on ${failed.length} site(s)`)
  return done
}

export function planAllReminders(pool: pg.Pool, now: Date): Promise<number> {
  return forEachSendingSite(pool, 'sms-plan', (site) =>
    withTenant(
      pool,
      site.siteId,
      async (client) =>
        (await planSiteReminders(client, site, now)) + (await planAppliedMoves(client, site, now)),
    ),
  )
}

/** The sender's pass: every facility's due messages. */
export function sendAllDue(pool: pg.Pool): Promise<number> {
  return forEachSendingSite(pool, 'sms-send', (site) => sendDue(pool, site))
}

export async function smsOverview(pool: pg.Pool, siteId: string): Promise<SmsOverview> {
  const keyring = requirePayloadKeyring()
  return withTenant(pool, siteId, async (client) => {
    const balance = await client.query<{ balance: number }>(
      `SELECT COALESCE(SUM(delta), 0)::int AS balance FROM sms_credit_ledger WHERE site_id = $1`,
      [siteId],
    )
    const { rows } = await client.query<{
      id: string
      kind: SmsJournalEntry['kind']
      status: SmsJournalEntry['status']
      suppression: SmsJournalEntry['reason'] | null
      planned_for: Date
      sent_at: Date | null
      to_enc: string
      segments: number
    }>(
      `SELECT id::text AS id, kind, status, suppression, planned_for, sent_at, to_enc, segments
         FROM sms_messages WHERE site_id = $1
        ORDER BY COALESCE(sent_at, planned_for) DESC
        LIMIT 50`,
      [siteId],
    )
    return {
      driver: smsConfig().gateway?.name ?? 'none',
      balance: balance.rows[0]?.balance ?? 0,
      journal: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        status: row.status,
        ...(row.suppression ? { reason: row.suppression } : {}),
        plannedFor: (row.sent_at ?? row.planned_for).toISOString(),
        to: maskPhone(decryptField(keyring, siteId, row.to_enc) ?? ''),
        segments: row.segments,
      })),
    }
  })
}

/** An administrator's test message, sent at once with the facility's confirmation text. */
export async function sendTestMessage(
  pool: pg.Pool,
  siteId: string,
  phone: string,
): Promise<{ ok: true } | Fail> {
  if (!smsConfig().gateway) return { ok: false, code: 'sms.unavailable' }
  const row = await siteRow(pool, siteId)
  const config = (row?.config ?? {}) as Record<string, unknown>
  const settings = parseSmsSettings(config.sms)
  const site =
    row && settings
      ? siteSmsOf({ ...row, config: { ...config, sms: { ...settings, enabled: true } } })
      : null
  if (!site) return { ok: false, code: 'booking.not_configured' }
  const id = await withTenant(pool, siteId, (client) => planTest(client, site, phone))
  if (!id) return { ok: false, code: 'validation.failed' }
  const sent = await sendDue(pool, site, id)
  return sent > 0 ? { ok: true } : { ok: false, code: 'sms.no_credit' }
}

/** Plan recalls under consent rules; send if any were planned. */
export async function sendRecalls(
  pool: pg.Pool,
  siteId: string,
  items: readonly RecallItem[],
): Promise<{ ok: true; results: RecallResult[] } | Fail> {
  if (!smsConfig().gateway) return { ok: false, code: 'sms.unavailable' }
  const row = await siteRow(pool, siteId)
  const site = row ? siteSmsOf(row) : null
  if (!site?.settings.recall) return { ok: false, code: 'sms.unavailable' }
  const results = await withTenant(pool, siteId, (client) =>
    planRecalls(client, site, items, new Date()),
  )
  if (results.some((r) => r.outcome === 'planned')) await sendDue(pool, site)
  return { ok: true, results }
}

/** Grant credit on an existing transaction (e.g. create-site). */
export async function grantSmsCreditOnClient(
  owner: pg.PoolClient,
  siteId: string,
  amount: number,
  operatorId: string | null,
  note = '',
): Promise<number> {
  const total = await asTenant(owner, siteId, async (client) => {
    await client.query(
      `INSERT INTO sms_credit_ledger (site_id, delta, reason) VALUES ($1, $2, 'grant')`,
      [siteId, amount],
    )
    const { rows } = await client.query<{ balance: number }>(
      `SELECT COALESCE(SUM(delta), 0)::int AS balance FROM sms_credit_ledger WHERE site_id = $1`,
      [siteId],
    )
    return rows[0]?.balance ?? 0
  })
  await writePlatformAudit(owner, operatorId, 'site.sms_credit', siteId, {
    amount,
    ...(note ? { note } : {}),
  })
  return total
}

export async function grantSmsCredit(
  pool: pg.Pool,
  siteId: string,
  amount: number,
  operatorId: string | null,
  note = '',
): Promise<{ ok: true; balance: number } | Fail> {
  if (!(await siteRow(pool, siteId))) return { ok: false, code: 'site.not_found' }
  const balance = await withTransaction(pool, (owner) =>
    grantSmsCreditOnClient(owner, siteId, amount, operatorId, note),
  )
  return { ok: true, balance }
}

/**
 * A delivery receipt from the gateway: `{ reference: "<siteId>.<messageId>", status }`, signed with
 * `X-Signature: v1=<hex HMAC-SHA256 of the raw body>` under `SMS_RECEIPT_SECRET`.
 */
export async function recordReceipt(
  pool: pg.Pool,
  rawBody: string,
  signature: string | undefined,
): Promise<{ ok: true } | Fail> {
  const secret = smsConfig().receiptSecret
  if (!secret || !signature?.startsWith('v1=')) return { ok: false, code: 'sms.receipt_invalid' }
  const expected = createHmac('sha256', secret).update(rawBody).digest()
  const given = Buffer.from(signature.slice(3), 'hex')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, code: 'sms.receipt_invalid' }
  }
  let body: { reference?: unknown; status?: unknown }
  try {
    body = JSON.parse(rawBody) as typeof body
  } catch {
    return { ok: false, code: 'validation.failed' }
  }
  const [siteId, messageId] = typeof body.reference === 'string' ? body.reference.split('.') : []
  if (!siteId || !messageId || (body.status !== 'delivered' && body.status !== 'failed')) {
    return { ok: false, code: 'validation.failed' }
  }
  await withTenant(pool, siteId, (client) =>
    body.status === 'delivered'
      ? client.query(
          `UPDATE sms_messages SET status = 'delivered', delivered_at = now()
            WHERE site_id = $1 AND id = $2::uuid AND status = 'sent'`,
          [siteId, messageId],
        )
      : client.query(
          `UPDATE sms_messages SET status = 'failed' WHERE site_id = $1 AND id = $2::uuid AND status = 'sent'`,
          [siteId, messageId],
        ),
  )
  return { ok: true }
}

/** A patient's "no more messages" for the number of one booking, from its manage link. */
export async function optOutBooking(
  client: pg.PoolClient,
  siteId: string,
  bookingId: string,
  callingCode: unknown,
): Promise<void> {
  const phone = await bookingPhone(client, siteId, bookingId)
  if (!phone) return
  const hash = keyedDigest(
    requirePayloadKeyring(),
    siteId,
    'sms-phone',
    phoneKey(phone, isCallingCode(callingCode) ? callingCode : undefined),
  )
  await client.query(
    `INSERT INTO phone_rules (site_id, phone_hash, rule) VALUES ($1, $2, 'opt_out') ON CONFLICT DO NOTHING`,
    [siteId, hash],
  )
  await client.query(`UPDATE online_bookings SET sms_reminders = false WHERE site_id = $1 AND id = $2`, [
    siteId,
    bookingId,
  ])
}
