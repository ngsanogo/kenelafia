import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'

/** Envelope marker stored in JSONB when payload is encrypted at rest. */
export const SERVER_ENC_MARKER = '_serverEnc'

/**
 * AES-GCM authentication tag length, in bytes (128-bit). Pinned on BOTH cipher and decipher.
 * On decryption this is the security-critical one: without it, Node accepts any valid GCM tag length
 * (down to 4 bytes / 32 bits), so a truncated tag on an attacker-controlled envelope becomes
 * forgeable — defeating the very tamper-detection the at-rest encryption exists for. Flagged by
 * semgrep `gcm-no-tag-length`.
 */
const GCM_TAG_LENGTH = 16

/** The generation of a deployment that has never rotated its payload secret. */
const FIRST_KEY_GENERATION = 1

export interface ServerEncEnvelope {
  /**
   * FORMAT version of the envelope — not the key. The two are separate on purpose: an algorithm
   * change and a key rotation are different events with different blast radii, and a single number
   * that counted both (algorithm steps and key-storage changes in one sequence) could not express
   * "same format, new key", which is the only one of the two that happens on a schedule.
   */
  v: 1
  /** Key generation that produced `ct`. */
  k: number
  iv: string
  ct: string
  tag: string
}

/** One generation of the at-rest payload key. */
interface PayloadKey {
  readonly generation: number
  readonly secret: string
}

/**
 * Every generation a deployment can READ, and the single one it WRITES.
 *
 * Two generations coexisting is what makes rotation an operation rather than an outage: the day a
 * secret is exposed, `docs/compliance/data-breach-procedure.md` asks for it to be replaced, and
 * without a keyring that means stopping the service and re-encrypting the whole database in one
 * transaction with no way back.
 */
export interface PayloadKeyring {
  readonly current: PayloadKey
  /** generation → secret, for envelopes written before the last rotation. */
  readonly previous: ReadonlyMap<number, string>
}

/**
 * An envelope names a generation whose secret this process does not hold.
 *
 * Distinct from a decryption failure on purpose: "I cannot read this because the operator retired
 * the key too early" and "this ciphertext has been tampered with" call for opposite responses, and
 * a single opaque throw would leave the re-encryption walk unable to tell them apart.
 */
class UnknownKeyGenerationError extends Error {
  readonly generation: number
  constructor(generation: number) {
    super(
      `No secret for payload key generation ${generation}. ` +
        'Restore it in SYNC_PAYLOAD_SECRET_PREVIOUS, or the data written under it stays unreadable.',
    )
    this.name = 'UnknownKeyGenerationError'
    this.generation = generation
  }
}

/** Build a keyring for a deployment that has never rotated (one secret, generation 1). */
export function singleKeyring(secret: string): PayloadKeyring {
  return { current: { generation: FIRST_KEY_GENERATION, secret }, previous: new Map() }
}

function secretForGeneration(keyring: PayloadKeyring, generation: number): string {
  if (generation === keyring.current.generation) return keyring.current.secret
  const previous = keyring.previous.get(generation)
  if (previous === undefined) throw new UnknownKeyGenerationError(generation)
  return previous
}

function isKeyGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
}

/** Which at-rest vault a site key opens — clinical payloads vs identifying Patient half. */
export type PayloadVault = 'clinical' | 'identity'

function deriveSiteKey(secret: string, siteId: string, vault: PayloadVault = 'clinical'): Buffer {
  const label = vault === 'identity' ? `kenelafia:identity:site:${siteId}` : `kenelafia:site:${siteId}`
  return createHmac('sha256', secret).update(label).digest()
}

export function isEncryptedEnvelope(payload: Record<string, unknown>): boolean {
  const enc = payload[SERVER_ENC_MARKER]
  if (enc == null || typeof enc !== 'object') return false
  const envelope = enc as ServerEncEnvelope
  // A `k` that is not a positive integer is a tampered envelope, refused here rather than carried
  // into the key lookup.
  return envelope.v === 1 && isKeyGeneration(envelope.k) && typeof envelope.ct === 'string'
}

/**
 * Encrypt entity payload for PostgreSQL storage (at-rest protection).
 *
 * Always writes the current generation into `k`, including generation 1. Omitting it there would
 * save three bytes and cost the property the whole mechanism exists for: a stored envelope that
 * says which key produced it, without anyone having to know when it was written.
 */
export function encryptPayload(
  keyring: PayloadKeyring,
  siteId: string,
  payload: Record<string, unknown>,
  vault: PayloadVault = 'clinical',
): Record<string, unknown> {
  if (isEncryptedEnvelope(payload)) return payload
  const key = deriveSiteKey(keyring.current.secret, siteId, vault)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LENGTH })
  const pt = Buffer.from(JSON.stringify(payload), 'utf8')
  const ct = Buffer.concat([cipher.update(pt), cipher.final()])
  const tag = cipher.getAuthTag()
  const envelope: ServerEncEnvelope = {
    v: 1,
    k: keyring.current.generation,
    iv: iv.toString('base64url'),
    ct: ct.toString('base64url'),
    tag: tag.toString('base64url'),
  }
  return { [SERVER_ENC_MARKER]: envelope }
}

/**
 * Decrypt an entity payload read from PostgreSQL.
 *
 * Rejects a row that is not an envelope instead of passing it through. Every writer encrypts
 * (see apply.ts), so cleartext at rest means a bug or tampering, and a silent pass-through would
 * hide it.
 */
export function decryptPayload(
  keyring: PayloadKeyring,
  siteId: string,
  stored: Record<string, unknown>,
  vault: PayloadVault = 'clinical',
): Record<string, unknown> {
  if (!isEncryptedEnvelope(stored)) {
    throw new Error('Refusing to read a payload that is not encrypted at rest.')
  }
  const enc = stored[SERVER_ENC_MARKER] as ServerEncEnvelope
  const key = deriveSiteKey(secretForGeneration(keyring, enc.k), siteId, vault)
  const iv = Buffer.from(enc.iv, 'base64url')
  const ct = Buffer.from(enc.ct, 'base64url')
  const tag = Buffer.from(enc.tag, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LENGTH })
  decipher.setAuthTag(tag)
  const pt = Buffer.concat([decipher.update(ct), decipher.final()])
  return JSON.parse(pt.toString('utf8')) as Record<string, unknown>
}

/**
 * Keyed digest of a wire change — audit metadata without storing PHI.
 *
 * Keyed by the deployment's payload secret: a public key would let a reader with database access
 * but without the secret still hold a verifiable digest of every change. The digest is only ever
 * written (dedup is by `change_id`), so re-keying breaks nothing: existing rows keep their old
 * value.
 */
export function changePayloadHash(secret: string, change: Record<string, unknown>): string {
  return createHmac('sha256', `${secret}:sync-received`).update(JSON.stringify(change)).digest('hex')
}

/**
 * A keyed digest of one value for one site and one purpose (`booking-phone`): equal values give
 * equal digests, so a column can be counted or matched without holding the value in clear, and a
 * reader of the database without the payload secret cannot test a guess against it. Keyed by the
 * CURRENT secret: after a rotation new rows digest differently from old ones, which is acceptable
 * for what it serves — counting a phone number's pending bookings, which never live long.
 */
export function keyedDigest(
  keyring: PayloadKeyring,
  siteId: string,
  purpose: string,
  value: string,
): string {
  const key = createHmac('sha256', keyring.current.secret)
    .update(`kenelafia:${purpose}:site:${siteId}`)
    .digest()
  return createHmac('sha256', key).update(value).digest('hex')
}

/**
 * Encrypt one free-text field for at-rest storage (e.g. `access_audit.reason`, a break-glass
 * justification typed by a caregiver). Returns a compact `v1.k<n>:iv:ct:tag` base64url string, or
 * `null` for an empty input. Same per-site AES-256-GCM key as {@link encryptPayload}, so a
 * break-glass reason is protected exactly like every other clinical field at rest.
 */
export function encryptField(
  keyring: PayloadKeyring,
  siteId: string,
  plaintext: string | null | undefined,
): string | null {
  if (plaintext == null || plaintext === '') return null
  const key = deriveSiteKey(keyring.current.secret, siteId)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LENGTH })
  const ct = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()])
  const tag = cipher.getAuthTag()
  const prefix = `v1.k${keyring.current.generation}`
  return `${prefix}:${iv.toString('base64url')}:${ct.toString('base64url')}:${tag.toString('base64url')}`
}

/**
 * Generation named by a field prefix, or `null` when the prefix is not a field envelope at all.
 *
 * `v1.k<n>` is the only accepted spelling. Anything else — a cleartext value that happens to contain
 * three colons, a `v2` from a future format — returns `null` so the caller refuses rather than
 * guesses.
 */
function fieldPrefixGeneration(prefix: string): number | null {
  const match = /^v1\.k([1-9][0-9]*)$/.exec(prefix)
  return match ? Number(match[1]) : null
}

/** Inverse of {@link encryptField}. Throws on a value that is not a v1 envelope (fail-closed). */
export function decryptField(
  keyring: PayloadKeyring,
  siteId: string,
  stored: string | null | undefined,
): string | null {
  if (stored == null) return null
  const parts = stored.split(':')
  const generation = parts.length === 4 ? fieldPrefixGeneration(parts[0]) : null
  if (generation === null) {
    throw new Error('Refusing to read a field that is not encrypted at rest.')
  }
  const [, iv, ct, tag] = parts
  const key = deriveSiteKey(secretForGeneration(keyring, generation), siteId)
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), {
    authTagLength: GCM_TAG_LENGTH,
  })
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  const pt = Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()])
  return pt.toString('utf8')
}
