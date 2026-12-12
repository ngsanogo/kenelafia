import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  isTimeZone,
  parseSmsSettings,
  phoneKey,
  isCallingCode,
  type SmsKind,
  type SmsSettings,
} from '@kenelafia/api-contract'
import { requirePayloadKeyring } from '../../config.js'
import { encryptField, keyedDigest } from '../../crypto/payloadCrypto.js'

/** How far ahead the planner writes reminders: the longest lead and a margin. */
export const PLAN_AHEAD_HOURS = 49
/** A reminder whose time passed by more than this while the server was down is not sent late. */
export const LATE_AFTER_MINUTES = 90
/** Delays before each new attempt when the gateway may come back. */
export const RETRY_MINUTES = [1, 5, 30, 120]
/** Messages one site sends per pass, so one busy facility cannot hold the others back. */
export const SEND_BATCH = 25

export interface SiteSms {
  siteId: string
  siteName: string
  timeZone: string
  callingCode?: string
  settings: SmsSettings
}

/** A site's message settings, when it sends messages and knows its clock; else `null`. */
export function siteSmsOf(site: { id: string; name: string; config: unknown }): SiteSms | null {
  const config = (site.config && typeof site.config === 'object' ? site.config : {}) as Record<
    string,
    unknown
  >
  const settings = parseSmsSettings(config.sms)
  if (!settings?.enabled || !isTimeZone(config.timeZone)) return null
  return {
    siteId: site.id,
    siteName: site.name,
    timeZone: config.timeZone,
    ...(isCallingCode(config.callingCode) ? { callingCode: config.callingCode } : {}),
    settings,
  }
}

/** The keyed digest `phone_rules` matches a number by: an opt-out, a booking block. */
export function phoneDigest(siteId: string, phone: string, callingCode?: string): string {
  return keyedDigest(requirePayloadKeyring(), siteId, 'sms-phone', phoneKey(phone, callingCode))
}

/** A number as a message holds it: sealed, beside the digest an opt-out is matched by. */
export function sealedNumber(site: SiteSms, phone: string): { toEnc: string; hash: string } | null {
  const toEnc = encryptField(requirePayloadKeyring(), site.siteId, phone)
  return toEnc ? { toEnc, hash: phoneDigest(site.siteId, phone, site.callingCode) } : null
}

interface PlanRow {
  kind: SmsKind
  dedupeKey: string
  bookingId?: string
  appointmentId?: string
  appointmentStart?: string
  practitionerId?: string
  /** For an offer: the earlier time it names. */
  offerStart?: string
  /** For a recall: the patient it is for. */
  subjectId?: string
  plannedFor: Date
  phone: string
}

/** Write a planned message; a key already planned is left as it is. Returns the new id, or null. */
export async function plan(client: pg.PoolClient, site: SiteSms, row: PlanRow): Promise<string | null> {
  const number = sealedNumber(site, row.phone)
  if (!number) return null
  const id = randomUUID()
  const { rowCount } = await client.query(
    `INSERT INTO sms_messages
       (id, site_id, kind, dedupe_key, booking_id, appointment_id, appointment_start, practitioner_id,
        planned_for, to_enc, phone_hash, offer_start, subject_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     ON CONFLICT (site_id, dedupe_key) DO NOTHING`,
    [
      id,
      site.siteId,
      row.kind,
      row.dedupeKey,
      row.bookingId ?? null,
      row.appointmentId ?? null,
      row.appointmentStart ?? null,
      row.practitionerId ?? null,
      row.plannedFor,
      number.toEnc,
      number.hash,
      row.offerStart ?? null,
      row.subjectId ?? null,
    ],
  )
  return (rowCount ?? 0) > 0 ? id : null
}
