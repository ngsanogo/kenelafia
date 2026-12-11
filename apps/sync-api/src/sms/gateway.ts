/**
 * Operator-configured SMS driver (`none` | `log` | `http`). Message text (manage links) must not
 * appear in application logs — only gateway or demo panel.
 */
import type { DemoPhoneMessage, SmsDriverName } from '@kenelafia/api-contract'
import { isProductionRuntime } from '../config.js'
import { readSecretEnv } from '../crypto/secretEnv.js'
import { demoSecretsAccepted } from '../runtime/runtimeConfig.js'
import { log } from '../runtime/observability.js'

interface SendResult {
  ok: boolean
  /** The gateway's id for the message, when it gives one. */
  providerId?: string
  /** A refusal worth trying again later (the gateway is down), not a refused message. */
  retry?: boolean
}

export interface SmsGateway {
  name: SmsDriverName
  send(input: { siteId: string; messageId: string; to: string; text: string }): Promise<SendResult>
}

/** How long one call to the gateway may take. */
const GATEWAY_TIMEOUT_MS = 10_000

/** Messages the demo phone keeps per facility: the latest ones. */
const DEMO_PHONE_KEEP = 50
const demoPhone = new Map<string, DemoPhoneMessage[]>()

/** The demo phone of one facility: what the `log` gateway "sent", newest first. */
export function demoPhoneMessages(siteId: string): DemoPhoneMessage[] {
  return [...(demoPhone.get(siteId) ?? [])].reverse()
}

const logGateway: SmsGateway = {
  name: 'log',
  async send({ siteId, messageId, to, text }) {
    const kept = demoPhone.get(siteId) ?? []
    kept.push({ id: messageId, to, text, sentAt: new Date().toISOString() })
    demoPhone.set(siteId, kept.slice(-DEMO_PHONE_KEEP))
    log('info', 'sms_logged', { site: siteId, message: messageId })
    return { ok: true, providerId: `log-${messageId}` }
  },
}

function httpGateway(url: string, token: string, sender: string): SmsGateway {
  return {
    name: 'http',
    async send({ siteId, messageId, to, text }) {
      let res: Response
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ to, from: sender, text, reference: `${siteId}.${messageId}` }),
          signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
          redirect: 'error',
        })
      } catch {
        return { ok: false, retry: true }
      }
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { id?: unknown } | null
        return { ok: true, ...(typeof body?.id === 'string' ? { providerId: body.id } : {}) }
      }
      // A 4xx is this message refused for good (a malformed number); anything else, try again.
      return { ok: false, retry: res.status === 429 || res.status >= 500 }
    },
  }
}

export interface SmsConfig {
  gateway: SmsGateway | null
  /** Where the patient pages live, for the links a message carries. */
  webOrigin: string | null
  /** The key delivery receipts are signed with (`http` only). */
  receiptSecret: string | null
}

function firstOrigin(): string | null {
  const first = (process.env.CORS_ORIGIN ?? '').split(',')[0]?.trim()
  return first ? first.replace(/\/$/, '') : null
}

/** Boot-time read; throws on driver/env that cannot send or verify receipts. */
export function readSmsConfig(): SmsConfig {
  const driver = (process.env.SMS_DRIVER ?? '').trim() || 'none'
  if (driver === 'none') return { gateway: null, webOrigin: null, receiptSecret: null }
  if (driver !== 'log' && driver !== 'http') {
    throw new Error(`SMS_DRIVER must be none, log or http (got ${JSON.stringify(driver)}).`)
  }
  const webOrigin = firstOrigin()
  if (!webOrigin)
    throw new Error('SMS_DRIVER needs CORS_ORIGIN: its first origin is where message links lead.')
  if (driver === 'log') {
    if (isProductionRuntime() && !demoSecretsAccepted()) {
      throw new Error(
        'SMS_DRIVER=log keeps messages in memory instead of sending them: it is refused under ' +
          'NODE_ENV=production outside the demo (SYNC_ACCEPT_DEMO_SECRETS with loopback origins).',
      )
    }
    return { gateway: logGateway, webOrigin, receiptSecret: null }
  }
  const url = process.env.SMS_HTTP_URL?.trim() ?? ''
  const sender = process.env.SMS_SENDER?.trim() ?? ''
  const token = readSecretEnv('SMS_HTTP_TOKEN')
  const receiptSecret = readSecretEnv('SMS_RECEIPT_SECRET')
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('SMS_DRIVER=http needs SMS_HTTP_URL, the gateway address.')
  }
  if (isProductionRuntime() && parsed.protocol !== 'https:') {
    throw new Error('SMS_HTTP_URL must be https under NODE_ENV=production.')
  }
  if (!token) throw new Error('SMS_DRIVER=http needs SMS_HTTP_TOKEN (or SMS_HTTP_TOKEN_FILE).')
  if (!sender)
    throw new Error('SMS_DRIVER=http needs SMS_SENDER, the name or number messages come from.')
  if (!receiptSecret || receiptSecret.length < 32) {
    throw new Error(
      'SMS_DRIVER=http needs SMS_RECEIPT_SECRET (32 characters at least) to check delivery receipts.',
    )
  }
  return { gateway: httpGateway(parsed.toString(), token, sender), webOrigin, receiptSecret }
}

let cached: SmsConfig | null = null

/** The gateway settings, read once. Tests reset them with {@link resetSmsConfigForTests}. */
export function smsConfig(): SmsConfig {
  cached ??= readSmsConfig()
  return cached
}

export function resetSmsConfigForTests(): void {
  cached = null
  demoPhone.clear()
}
