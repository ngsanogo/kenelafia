import { afterEach, describe, expect, it } from 'vitest'
import { requirePayloadSecret } from '../config.js'
import {
  SERVER_ENC_MARKER,
  type ServerEncEnvelope,
  changePayloadHash,
  decryptField,
  decryptPayload,
  encryptField,
  encryptPayload,
  isEncryptedEnvelope,
  singleKeyring,
} from './payloadCrypto.js'

/**
 * At-rest encryption of patient payloads — the server side.
 *
 * Every write must go through `encryptPayload`/`decryptPayload`, and `requirePayloadSecret` must
 * refuse to run without a secret in every environment, not just production: a regression in
 * either one reintroduces cleartext PHI in PostgreSQL, and nothing else in the suite would catch
 * it.
 */

const ORIGINAL_ENV = { ...process.env }

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
})

const SECRET = 'x'.repeat(32)
/** A deployment that has never rotated: generation 1, one secret, no history. */
const KEYRING = singleKeyring(SECRET)
const SITE_A = 'site-a'
const SITE_B = 'site-b'
const PHI = { id: 'p1', kind: 'Patient', familyName: 'Konaté', givenName: 'Aminata' }

function envelopeOf(stored: Record<string, unknown>): ServerEncEnvelope {
  return stored[SERVER_ENC_MARKER] as ServerEncEnvelope
}

/**
 * Tamper one byte of a base64url field — what an attacker editing the JSONB column does.
 *
 * Tamper the DECODED bytes, never the base64url characters. base64 packs 6 bits per character,
 * so when the byte length is not a multiple of 3 the final character carries trailing bits that
 * the decoder discards. Editing only those bits yields a different string that decodes to the
 * SAME ciphertext, so decryption would legitimately succeed and the assertion would fail.
 */
function flipByte(b64url: string, index: number): string {
  const raw = Buffer.from(b64url, 'base64url')
  raw[index] ^= 0x01
  return raw.toString('base64url')
}

describe('encryptPayload / decryptPayload — PHI at rest', () => {
  it('round-trips a patient payload unchanged', () => {
    const stored = encryptPayload(KEYRING, SITE_A, PHI)
    expect(decryptPayload(KEYRING, SITE_A, stored)).toEqual(PHI)
  })

  it('leaves NO cleartext PHI in the stored envelope', () => {
    const stored = encryptPayload(KEYRING, SITE_A, PHI)
    // The whole point: the family name must not be readable in what reaches PostgreSQL.
    expect(JSON.stringify(stored)).not.toContain('Konaté')
    expect(JSON.stringify(stored)).not.toContain('Aminata')
    expect(Object.keys(stored)).toEqual([SERVER_ENC_MARKER])
    expect(isEncryptedEnvelope(stored)).toBe(true)
  })

  it('derives a DIFFERENT key per site: site B cannot read site A rows', () => {
    const stored = encryptPayload(KEYRING, SITE_A, PHI)
    // Cross-tenant read at the crypto layer — must fail, not return garbage.
    expect(() => decryptPayload(KEYRING, SITE_B, stored)).toThrow(/unable to authenticate data/)
  })

  it('rejects a wrong secret rather than returning garbage', () => {
    const stored = encryptPayload(KEYRING, SITE_A, PHI)
    expect(() => decryptPayload(singleKeyring('y'.repeat(32)), SITE_A, stored)).toThrow(
      /unable to authenticate data/,
    )
  })

  it('detects tampering with the ciphertext, at EVERY byte position', () => {
    const env = envelopeOf(encryptPayload(KEYRING, SITE_A, PHI))
    const length = Buffer.from(env.ct, 'base64url').length
    // Every position, not a lucky one: a tamper anywhere must be caught.
    for (let i = 0; i < length; i++) {
      const stored = { [SERVER_ENC_MARKER]: { ...env, ct: flipByte(env.ct, i) } }
      expect(() => decryptPayload(KEYRING, SITE_A, stored), `byte ${i}`).toThrow(
        /unable to authenticate data/,
      )
    }
  })

  it('detects tampering with the IV or the auth tag', () => {
    const env = envelopeOf(encryptPayload(KEYRING, SITE_A, PHI))
    for (const field of ['iv', 'tag'] as const) {
      const stored = { [SERVER_ENC_MARKER]: { ...env, [field]: flipByte(env[field], 0) } }
      expect(() => decryptPayload(KEYRING, SITE_A, stored), field).toThrow(/unable to authenticate data/)
    }
  })

  it('REFUSES a TRUNCATED auth tag — a short GCM tag is brute-forceable', () => {
    // A prefix of the real 16-byte tag: without a pinned `authTagLength`, Node accepts GCM tags down
    // to 4 bytes (32 bits) and would DECRYPT this successfully at a far weaker forgery bound. With the
    // tag length pinned, `setAuthTag` refuses any tag that is not 16 bytes. (semgrep gcm-no-tag-length)
    const env = envelopeOf(encryptPayload(KEYRING, SITE_A, PHI))
    const fullTag = Buffer.from(env.tag, 'base64url')
    expect(fullTag.length).toBe(16)
    for (const shortLen of [4, 8, 12, 15]) {
      const truncated = fullTag.subarray(0, shortLen).toString('base64url')
      const stored = { [SERVER_ENC_MARKER]: { ...env, tag: truncated } }
      expect(() => decryptPayload(KEYRING, SITE_A, stored), `${shortLen}-byte tag`).toThrow(
        /Invalid authentication tag length/,
      )
    }
  })

  it('is idempotent: re-encrypting an envelope does not double-wrap it', () => {
    const once = encryptPayload(KEYRING, SITE_A, PHI)
    const twice = encryptPayload(KEYRING, SITE_A, once)
    expect(twice).toEqual(once)
    expect(decryptPayload(KEYRING, SITE_A, twice)).toEqual(PHI)
  })

  it('REFUSES to read a row that is not encrypted rather than passing it through', () => {
    // Every writer encrypts, so cleartext at rest is a bug or tampering: passing it through would
    // let unencrypted rows go unnoticed, since reads would keep working.
    expect(isEncryptedEnvelope({ ...PHI })).toBe(false)
    expect(() => decryptPayload(KEYRING, SITE_A, { ...PHI })).toThrow(/not encrypted/)
  })

  it('REFUSES an envelope that does not name the key generation it was written under', () => {
    const { k: _k, ...unnamed } = envelopeOf(encryptPayload(KEYRING, SITE_A, PHI))
    expect(isEncryptedEnvelope({ [SERVER_ENC_MARKER]: unnamed })).toBe(false)
    expect(() => decryptPayload(KEYRING, SITE_A, { [SERVER_ENC_MARKER]: unnamed })).toThrow(
      /not encrypted/,
    )
  })

  it('produces a different ciphertext each time (fresh IV, no ECB-style leak)', () => {
    const a = JSON.stringify(encryptPayload(KEYRING, SITE_A, PHI))
    const b = JSON.stringify(encryptPayload(KEYRING, SITE_A, PHI))
    expect(a).not.toEqual(b)
  })
})

describe('requirePayloadSecret — no secret, no server, in EVERY environment', () => {
  it('accepts a secret of at least 32 characters', () => {
    process.env.SYNC_PAYLOAD_SECRET = SECRET
    expect(requirePayloadSecret()).toBe(SECRET)
  })

  it('REFUSES a short secret (would encrypt with a weak key)', () => {
    process.env.SYNC_PAYLOAD_SECRET = 'too-short'
    expect(() => requirePayloadSecret()).toThrow(/SYNC_PAYLOAD_SECRET/)
  })

  it('REFUSES whitespace padding used to reach the length', () => {
    process.env.SYNC_PAYLOAD_SECRET = `  ${'a'.repeat(10)}${' '.repeat(30)}  `
    expect(() => requirePayloadSecret()).toThrow(/SYNC_PAYLOAD_SECRET/)
  })

  it('REFUSES when unset', () => {
    delete process.env.SYNC_PAYLOAD_SECRET
    expect(() => requirePayloadSecret()).toThrow(/SYNC_PAYLOAD_SECRET/)
  })

  /**
   * Requires the secret in every environment, not just production: a guard scoped to production
   * only leaves dev and demo storing cleartext, which is the one place nobody looks at the
   * database by hand.
   */
  it.each(['development', 'test', 'production', undefined])(
    'REFUSES without a secret when NODE_ENV=%s — dev is not an excuse to store PHI in the clear',
    (env) => {
      if (env === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = env
      delete process.env.SYNC_PAYLOAD_SECRET
      expect(() => requirePayloadSecret()).toThrow(/SYNC_PAYLOAD_SECRET/)
    },
  )
})

describe('encryptField / decryptField — free-text at rest (M-6)', () => {
  const SITE = 'site-abc'

  it('round-trips a break-glass reason', () => {
    const enc = encryptField(KEYRING, SITE, 'patient collapsed, no consent obtainable')
    expect(enc).not.toBeNull()
    expect(enc).not.toContain('collapsed') // stored value is opaque, never cleartext
    expect(decryptField(KEYRING, SITE, enc)).toBe('patient collapsed, no consent obtainable')
  })

  it('maps empty / null input to null (nothing to protect)', () => {
    expect(encryptField(KEYRING, SITE, null)).toBeNull()
    expect(encryptField(KEYRING, SITE, '')).toBeNull()
    expect(decryptField(KEYRING, SITE, null)).toBeNull()
  })

  it('is bound to the site: another site cannot open it', () => {
    const enc = encryptField(KEYRING, SITE, 'sensitive')
    expect(() => decryptField(KEYRING, 'other-site', enc)).toThrow(/unable to authenticate data/)
  })

  it('REFUSES a value that is not encrypted at rest (fail-closed)', () => {
    expect(() => decryptField(KEYRING, SITE, 'just cleartext')).toThrow(/not encrypted at rest/)
  })

  it('REFUSES a prefix that does not name the key generation', () => {
    const enc = encryptField(KEYRING, SITE, 'sensitive')!
    expect(enc).toMatch(/^v1\.k1:/)
    expect(() => decryptField(KEYRING, SITE, enc.replace(/^v1\.k1:/, 'v1:'))).toThrow(
      /not encrypted at rest/,
    )
  })

  it('REFUSES a truncated auth tag (pinned authTagLength)', () => {
    const enc = encryptField(KEYRING, SITE, 'sensitive')!
    const [v, iv, ct, tag] = enc.split(':')
    const truncated = Buffer.from(tag, 'base64url').subarray(0, 8).toString('base64url')
    expect(() => decryptField(KEYRING, SITE, `${v}:${iv}:${ct}:${truncated}`)).toThrow(
      /Invalid authentication tag length/,
    )
  })
})

describe('changePayloadHash — keyed, not a public constant (m-13)', () => {
  it('changes with the secret, so a reader without it cannot recompute the digest', () => {
    const change = { changeId: 'c1', entityType: 'Patient', patch: { family: 'X' } }
    const a = changePayloadHash('secret-a-min32-characters-aaaaaaa!', change)
    const b = changePayloadHash('secret-b-min32-characters-bbbbbbb!', change)
    expect(a).not.toBe(b)
    expect(a).toHaveLength(64) // sha-256 hex
  })
})
