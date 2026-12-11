/**
 * Keyed OMOP pseudonyms and date shifts for `/data/omop` and the dbt analytic schema.
 * HMAC under `OMOP_PSEUDONYM_SECRET` (not a digest of care UUIDs, not derived from the payload
 * keyring). Same shape as the PWA research pseudonym (`PSN-` + Crockford, 1–365 day shift) but a
 * different key (facility DEK vs server secret), so the two recipients cannot correlate.
 * Secret is read at use, never at boot — missing secret → refuse.
 */
import { createHmac } from 'node:crypto'
import { readSecretEnv } from '../crypto/secretEnv.js'

const OMOP_PSEUDONYM_SECRET_ENV = 'OMOP_PSEUDONYM_SECRET'

const MIN_SECRET_LENGTH = 32

/** 120 bits (same as the workstation). */
const PSEUDONYM_BYTES = 15

/** Max date shift in days; shift is always ≥ 1 so an exact date never survives. */
export const MAX_SHIFT_DAYS = 365

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export class OmopPseudonymKeyError extends Error {
  constructor(reason: 'missing' | 'too_short') {
    super(
      reason === 'missing'
        ? `${OMOP_PSEUDONYM_SECRET_ENV} is not set: no OMOP surface can pseudonymise without it.`
        : `${OMOP_PSEUDONYM_SECRET_ENV} is shorter than ${MIN_SECRET_LENGTH} characters.`,
    )
    this.name = 'OmopPseudonymKeyError'
  }
}

/** Throws {@link OmopPseudonymKeyError} — never returns a default. */
export function requireOmopPseudonymSecret(): string {
  const secret = readSecretEnv(OMOP_PSEUDONYM_SECRET_ENV)
  if (!secret) throw new OmopPseudonymKeyError('missing')
  if (secret.length < MIN_SECRET_LENGTH) throw new OmopPseudonymKeyError('too_short')
  return secret
}

function crockford(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31]
  return out
}

function grouped(prefix: string, token: string): string {
  return `${prefix}-${(token.match(/.{1,4}/g) ?? [token]).join('-')}`
}

/** Site-scoped OMOP pseudonymiser. */
export interface SitePseudonymiser {
  /** `person_source_value`, stable per patient. */
  person(patientId: string): string
  /** `visit_source_value`, stable per encounter. */
  visit(visitId: string): string
  /** Days into the past: 1 to {@link MAX_SHIFT_DAYS}. */
  shiftDays(patientId: string): number
}

export function sitePseudonymiser(secret: string, siteId: string): SitePseudonymiser {
  // Per-site key: shared patient UUIDs across facilities stay unlinkable.
  const siteKey = createHmac('sha256', secret).update(`kenelafia/omop-pseudonym/v1:${siteId}`).digest()
  const mac = (message: string): Buffer => createHmac('sha256', siteKey).update(message).digest()
  const token = (domain: string, value: string): string =>
    crockford(mac(`${domain}:${value}`).subarray(0, PSEUDONYM_BYTES))
  return {
    person: (patientId) => grouped('PSN', token('person', patientId)),
    visit: (visitId) => grouped('VIS', token('visit', visitId)),
    shiftDays: (patientId) => {
      const b = mac(`dateshift:${patientId}`)
      const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0
      return (n % MAX_SHIFT_DAYS) + 1
    },
  }
}

/**
 * `YYYY-MM-DD` moved `days` into the past (time of day dropped — OMOP keeps dates only).
 */
export function shiftedDay(iso: unknown, days: number): string | undefined {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return undefined
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  const at = Date.UTC(y, m - 1, d)
  // `Date.UTC` rolls invalid days (e.g. Feb 31) — round-trip check refuses them.
  if (new Date(at).toISOString().slice(0, 10) !== iso.slice(0, 10)) return undefined
  return new Date(at - days * 86_400_000).toISOString().slice(0, 10)
}
