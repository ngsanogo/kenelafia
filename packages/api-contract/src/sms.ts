/**
 * Patient SMS templates, length/encoding, reminder planning and recall request shapes.
 * Pure: no clock read, no I/O.
 */

import { addMinutes } from './appointmentSlot.js'
import { isUuidV4 } from './validation.js'

/** Hours before a visit a reminder may leave. */
export const REMINDER_LEADS = [2, 24, 48] as const
export type ReminderLead = (typeof REMINDER_LEADS)[number]

/** A message template's longest accepted length, before its placeholders are filled. */
export const SMS_TEMPLATE_MAX = 320

/** What a template may name; anything else in braces stays as typed. */
export const SMS_PLACEHOLDERS = ['site', 'date', 'time', 'clinician', 'link', 'code'] as const
export type SmsPlaceholder = (typeof SMS_PLACEHOLDERS)[number]

export interface SmsSettings {
  /**
   * Send messages at all: every online booking's confirmation, and reminders to the patients who
   * asked for them.
   */
  enabled: boolean
  /** Hours before the visit each reminder leaves, among {@link REMINDER_LEADS}. */
  leadHours: ReminderLead[]
  /** The message a booking's confirmation sends. */
  confirmation: string
  /** The message a reminder sends. */
  reminder: string
  /**
   * The message that offers an earlier free time to a patient who asked for one; `{date}` and
   * `{time}` name the earlier time. A facility that never wrote one sends no offer.
   */
  offer?: string
  /**
   * The message the desk sends a patient due for a follow-up. It names no clinical
   * reason — a shared phone must not tell a pregnancy or a child's vaccines — and `{link}` is the
   * facility's booking page. A facility that never wrote one sends no recall.
   */
  recall?: string
}

function isTemplate(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= SMS_TEMPLATE_MAX
}

/** Strict read of `SiteConfig.sms`: every field present and well typed, or `null`. */
export function parseSmsSettings(raw: unknown): SmsSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (
    Object.keys(o).some(
      (k) => !['enabled', 'leadHours', 'confirmation', 'reminder', 'offer', 'recall'].includes(k),
    )
  ) {
    return null
  }
  if (typeof o.enabled !== 'boolean') return null
  if (
    !Array.isArray(o.leadHours) ||
    !o.leadHours.every((h) => (REMINDER_LEADS as readonly unknown[]).includes(h)) ||
    new Set(o.leadHours).size !== o.leadHours.length
  ) {
    return null
  }
  if (!isTemplate(o.confirmation) || !isTemplate(o.reminder)) return null
  if (o.offer !== undefined && !isTemplate(o.offer)) return null
  if (o.recall !== undefined && !isTemplate(o.recall)) return null
  return {
    enabled: o.enabled,
    leadHours: [...(o.leadHours as ReminderLead[])].sort((a, b) => b - a),
    confirmation: o.confirmation.trim(),
    reminder: o.reminder.trim(),
    ...(o.offer !== undefined ? { offer: o.offer.trim() } : {}),
    ...(o.recall !== undefined ? { recall: o.recall.trim() } : {}),
  }
}

/** Fill a template's placeholders; an unknown or missing one is left out. */
export function renderSms(template: string, values: Partial<Record<SmsPlaceholder, string>>): string {
  return template
    .replace(/\{(\w+)\}/g, (whole, key: string) =>
      (SMS_PLACEHOLDERS as readonly string[]).includes(key)
        ? (values[key as SmsPlaceholder] ?? '')
        : whole,
    )
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

// ── Encoding and length ────────────────────────────────────────────────────

/** The GSM 03.38 basic character set, which every phone reads at 7 bits a character. */
const GSM7_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
)
/** The extension table: two septets each. */
const GSM7_EXTENDED = new Set('^{}\\[~]|€')

/** Letters outside GSM-7 that read the same without their mark, and typographic punctuation. */
const TO_GSM7: Record<string, string> = {
  â: 'a',
  á: 'a',
  ã: 'a',
  ê: 'e',
  ë: 'e',
  î: 'i',
  ï: 'i',
  í: 'i',
  ô: 'o',
  ó: 'o',
  õ: 'o',
  û: 'u',
  ú: 'u',
  ç: 'c',
  œ: 'oe',
  Œ: 'OE',
  À: 'A',
  Â: 'A',
  È: 'E',
  Ê: 'E',
  Ë: 'E',
  Î: 'I',
  Ï: 'I',
  Ô: 'O',
  Ù: 'U',
  Û: 'U',
  '’': "'",
  '‘': "'",
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  '…': '...',
  ' ': ' ',
  ' ': ' ',
}

/**
 * The same text in GSM-7 where a letter only loses its accent: a message in GSM-7 costs a segment
 * per 160 characters, one with a single character outside it a segment per 70.
 */
export function toGsm7(text: string): string {
  return [...text].map((ch) => TO_GSM7[ch] ?? ch).join('')
}

export interface SmsLength {
  encoding: 'gsm7' | 'ucs2'
  /** How many messages the network bills for it. */
  segments: number
}

export function smsLength(text: string): SmsLength {
  const chars = [...text]
  const gsm = chars.every((ch) => GSM7_BASIC.has(ch) || GSM7_EXTENDED.has(ch))
  if (gsm) {
    const septets = chars.reduce((n, ch) => n + (GSM7_EXTENDED.has(ch) ? 2 : 1), 0)
    return { encoding: 'gsm7', segments: septets <= 160 ? 1 : Math.ceil(septets / 153) }
  }
  const units = text.length
  return { encoding: 'ucs2', segments: units <= 70 ? 1 : Math.ceil(units / 67) }
}

// ── When reminders leave ───────────────────────────────────────────────────

/** One reminder to send: how long before, and when on the facility's wall clock. */
export interface PlannedReminder {
  lead: ReminderLead
  sendAt: string
}

/** Reminders still ahead of `now` — a lead whose send time has passed is dropped, not sent late. */
export function plannedReminders(
  start: string,
  leads: readonly ReminderLead[],
  now: string,
): PlannedReminder[] {
  return leads
    .map((lead) => ({ lead, sendAt: addMinutes(start, -lead * 60) }))
    .filter((r) => r.sendAt > now)
}

/** The journal key of one reminder: the same visit, lead and time are planned once. */
export function reminderKey(subject: string, lead: ReminderLead, start: string): string {
  return `rem:${subject}:${lead}:${start}`
}

/** The journal key of one offer: a booking is offered a given earlier time once. */
export function offerKey(bookingId: string, start: string): string {
  return `offer:${bookingId}:${start}`
}

// ── What the desk sees ─────────────────────────────────────────────────────

export type SmsKind = 'confirmation' | 'reminder' | 'offer' | 'recall' | 'test'
export type SmsStatus =
  'planned' | 'sending' | 'sent' | 'delivered' | 'failed' | 'cancelled' | 'suppressed'
/** Why a planned message was not sent. */
export type SmsSuppression = 'opted_out' | 'no_credit' | 'changed' | 'disabled'
export type SmsDriverName = 'none' | 'log' | 'http'

export interface SmsJournalEntry {
  id: string
  kind: SmsKind
  status: SmsStatus
  reason?: SmsSuppression
  /** When it leaves, or left (an instant). */
  plannedFor: string
  /** The number, masked to its last two digits: `•• •• •• 01`. */
  to: string
  segments: number
}

export interface SmsOverview {
  driver: SmsDriverName
  /** Messages the facility may still send. */
  balance: number
  journal: SmsJournalEntry[]
}

/** A message the demo gateway kept, link included, for the demo's own phone panel. */
export interface DemoPhoneMessage {
  id: string
  to: string
  text: string
  sentAt: string
}

/** A number as the journal shows it: its last two digits, enough to tell two apart. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  if (digits.length < 4) return '••'
  return `•• •• •• ${digits.slice(-2)}`
}

// ── Recalls ─────────────────────────────────────────────────────

/** A patient is texted a recall at most once in this many days, whatever it is about. */
export const RECALL_INTERVAL_DAYS = 7
/** The most patients one recall request names: a worklist screen, not a mailing. */
export const RECALLS_PER_REQUEST = 100

/** A follow-up the workstation found due: the patient, and a stable key of what is due. */
export interface RecallItem {
  patientId: string
  /** `cpn:<enrollment>`, `vax:<vaccine>:<dose>`: the contact attempt's recall key. */
  dueCode: string
}

/** What became of one recall: texted, or why not. */
export type RecallOutcome = 'planned' | 'no_consent' | 'no_phone' | 'opted_out' | 'recent'

export interface RecallResult extends RecallItem {
  outcome: RecallOutcome
}

const DUE_CODE = /^[a-z]+:[A-Za-z0-9:_.-]{1,96}$/

/** Strict read of a recall request: 1 to {@link RECALLS_PER_REQUEST} items, each once, or `null`. */
export function parseRecallRequest(raw: unknown): RecallItem[] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const recalls = (raw as { recalls?: unknown }).recalls
  if (!Array.isArray(recalls) || recalls.length === 0 || recalls.length > RECALLS_PER_REQUEST) {
    return null
  }
  const out: RecallItem[] = []
  const seen = new Set<string>()
  for (const item of recalls) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const { patientId, dueCode } = item as Record<string, unknown>
    if (typeof patientId !== 'string' || !isUuidV4(patientId)) return null
    if (typeof dueCode !== 'string' || !DUE_CODE.test(dueCode)) return null
    const key = `${patientId} ${dueCode}`
    if (seen.has(key)) return null
    seen.add(key)
    out.push({ patientId, dueCode })
  }
  return out
}
