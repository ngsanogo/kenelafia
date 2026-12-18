/**
 * RFC 6238 TOTP (SHA-1, 6 digits, 30 s). No third-party OTP library (licence + small algorithm).
 * Secrets are base32 (RFC 4648). Returns the matched counter so callers can refuse step replay.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const PERIOD_SEC = 30
const DIGITS = 6
/** Accept the previous and next step so a slow tap still works. */
const TOTP_WINDOW = 1

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20))
}

export function totpCode(secretBase32: string, atMs = Date.now()): string {
  return hotp(decodeBase32(secretBase32), Math.floor(atMs / 1000 / PERIOD_SEC))
}

/**
 * @returns the HOTP counter that matched, or `null`. The caller stores the counter and
 * refuses a later code whose counter is not strictly greater (replay of the same 30 s).
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  atMs = Date.now(),
  lastCounter: number | null = null,
): number | null {
  const trimmed = code.trim()
  if (!/^\d{6}$/.test(trimmed)) return null
  const secret = decodeBase32(secretBase32)
  const nowStep = Math.floor(atMs / 1000 / PERIOD_SEC)
  let matched: number | null = null
  for (let delta = -TOTP_WINDOW; delta <= TOTP_WINDOW; delta++) {
    const counter = nowStep + delta
    if (lastCounter !== null && counter <= lastCounter) continue
    const expected = hotp(secret, counter)
    if (codesEqual(expected, trimmed)) matched = counter
  }
  return matched
}

export function otpauthUrl(input: { secret: string; accountName: string; issuer: string }): string {
  const label = encodeURIComponent(`${input.issuer}:${input.accountName}`)
  const params = new URLSearchParams({
    secret: input.secret,
    issuer: input.issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(PERIOD_SEC),
  })
  return `otpauth://totp/${label}?${params.toString()}`
}

function hotp(secret: Buffer, counter: number): string {
  const buf = Buffer.alloc(8)
  buf.writeUInt32BE(Math.floor(counter / 0x1_0000_0000), 0)
  buf.writeUInt32BE(counter >>> 0, 4)
  const hmac = createHmac('sha1', secret).update(buf).digest()
  const offset = hmac[hmac.length - 1] & 0x0f
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)
  const otp = bin % 10 ** DIGITS
  return String(otp).padStart(DIGITS, '0')
}

function codesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function base32Encode(bytes: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
  return out
}

function decodeBase32(input: string): Buffer {
  let cleaned = ''
  for (const ch of input) {
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue
    cleaned += ch.toUpperCase()
  }
  while (cleaned.endsWith('=')) cleaned = cleaned.slice(0, -1)
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const ch of cleaned) {
    const idx = BASE32.indexOf(ch)
    if (idx < 0) throw new Error('invalid totp secret')
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}
