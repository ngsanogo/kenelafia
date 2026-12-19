/**
 * keyvault.ts — SINGLE SOURCE (SSOT) of Kéné Lafia's encryption primitives.
 *
 * Three uses share this module: (1) encrypted backup (`backup/crypto.ts`), (2) encryption of the
 * database AT REST (each sealed record — later steps), (3) the key VAULT (`vault`) that wraps the
 * data key (DEK) under each caregiver's password and under a recovery key. All WebCrypto (browser in
 * a secure context + Node ≥ 20).
 *
 * DEK/KEK model: ONE random 256-bit DEK per site encrypts all records (AES-GCM). The DEK is NEVER at
 * rest: it is wrapped by a KEK derived from the secret (PBKDF2-SHA256 600k). Opening = unwrapping the
 * DEK with the password (or the recovery key); the DEK lives only IN MEMORY, for the duration of the
 * session. Changing the password = re-wrapping the SAME DEK (no re-encryption of the database).
 *
 * SCOPE, vs `@kenelafia/api-contract`'s `password.ts`: this module derives a key to WRAP
 * the DEK (PBKDF2); that one derives a hash to PROVE a password (Argon2id). Both start from the same
 * password and are deliberately independent — only the hash crosses the network, so only the hash
 * has to match another machine's idea of it. The base64 helpers are duplicated for the same reason: this
 * module is browser-only, the contract must also run under `node dist/index.js`.
 */

import { newUuid } from './ids'

// OWASP baseline (2023+) for PBKDF2-HMAC-SHA256. One-shot cost at login/unlock.
// Product pin. Vitest sets KENELAFIA_FAST_KDF=1 (shared preset) to drop runtime cost.
// Fail-closed outside a Vitest worker: the hatch must not collapse DEK-wrap cost on a facility
// host even if an operator copies a CI env.
const PBKDF2_ITERATIONS = 600_000
const PBKDF2_TEST_ITERATIONS = 1_000

/**
 * Raised when `KENELAFIA_FAST_KDF=1` reaches a process that is not a Vitest worker.
 *
 * The guard is duplicated from `@kenelafia/api-contract`'s `password.ts` rather than shared, for
 * the same reason the base64 helpers above are (see the module header): this module is browser-only
 * and that one must also run under `node dist/index.js`. The stake here is the KEK that WRAPS the
 * site DEK — at 1 000 iterations an offline attacker who takes the IndexedDB file brute-forces the
 * password 600x cheaper, and every record sealed under that DEK is the prize.
 */
export class FastKdfOutsideTestsError extends Error {
  readonly code = 'kdf.fast_hatch_outside_tests'
  constructor() {
    super(
      'KENELAFIA_FAST_KDF=1 is set outside a Vitest run (@kenelafia/core keyvault). ' +
        'Refusing to wrap the DEK at the 1 000-iteration test cost. Unset the variable.',
    )
    this.name = 'FastKdfOutsideTestsError'
  }
}

function pbkdf2WriteCost(): number {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  const env = proc?.env
  if (env?.['KENELAFIA_FAST_KDF'] !== '1') return PBKDF2_ITERATIONS
  // Fail-closed, never fail-open: the hatch is honoured only alongside `VITEST`,
  // which Vitest sets in every worker. A browser has no `process`, so this cannot fire in the PWA.
  if (env['VITEST'] === undefined) throw new FastKdfOutsideTestsError()
  return PBKDF2_TEST_ITERATIONS
}

// ---- base64 encoding ----
export function toB64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let bin = ''
  for (const b of view) bin += String.fromCharCode(b)
  return btoa(bin)
}
export function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** CANONICAL serialization (sorted keys) → same content ⇒ same bytes ⇒ same deterministic ciphertext in tests. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

/**
 * Hexadecimal SHA-256 fingerprint of a string (content integrity, readable and stable fingerprint).
 * SHARED primitive (SSOT): content signature, backup, public key fingerprint. Canonical JSON
 * → SHA → fingerprint to compare before any merge/trust.
 */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Copy into a `Uint8Array` backed by a plain `ArrayBuffer`.
 *
 * A view over `ArrayBufferLike` is not assignable to Web Crypto when the DOM lib is loaded, and
 * `BufferSource` exists only in that lib. The server tsconfig loads `lib: ["ES2023"]` and does
 * not know the name (same constraint as `password.ts`). Allocating by length yields a view both
 * compilers accept.
 */
function cryptoBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

/** SHA-256 (hex) over raw BYTES (files/attachments) — integrity + deduplication. */
export async function sha256HexBytes(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const digest = await crypto.subtle.digest('SHA-256', cryptoBytes(view))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      out[k] = sortKeys((value as Record<string, unknown>)[k])
    }
    return out
  }
  return value
}

/** Derives an AES-GCM KEK (wrap/unwrap of the DEK) from a secret (password or recovery key). */
export async function deriveKek(
  secret: string,
  salt: Uint8Array,
  iterations: number = pbkdf2WriteCost(),
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: cryptoBytes(salt), iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

// ---- Recovery key (Crockford base32, 160 bits) ----
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ' // without I/L/O/U → safe human transcription
function toBase32(bytes: Uint8Array): string {
  let bits = 0,
    value = 0,
    out = ''
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

/** High-entropy RECOVERY key (160 bits), shown ONCE, to be kept off-device. */
export function generateRecoveryKey(): string {
  const raw = toBase32(crypto.getRandomValues(new Uint8Array(20)))
  return (raw.match(/.{1,4}/g) ?? [raw]).join('-')
}

/** Canonical form of an entered recovery key: uppercase, ambiguities O→0 / I,L→1, without separators. */
export function normalizeRecoveryKey(input: string): string {
  return input
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/[^0-9A-Z]/g, '')
}

// ---- DEK (data key) ----
/** Generates the raw bytes of a random 256-bit DEK. */
export function generateDek(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32))
}
/** Imports a DEK (raw bytes) as a non-extractable AES-GCM CryptoKey, for sealing/opening. */
export async function importDek(dekBytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', cryptoBytes(dekBytes), { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ])
}

// ---- DEK/KEK wrapping ----
/** Wrapping of a DEK by a KEK derived from a secret (password or recovery key). */
export interface KeyWrap {
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string }
  iv: string
  wrapped: string
}

/** Wraps the raw bytes of the DEK with a KEK derived from the secret. */
export async function wrapDek(dekBytes: Uint8Array, secret: string): Promise<KeyWrap> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const iterations = pbkdf2WriteCost()
  const kek = await deriveKek(secret, salt, iterations)
  const wrapped = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: cryptoBytes(iv) },
    kek,
    cryptoBytes(dekBytes),
  )
  return {
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toB64(salt) },
    iv: toB64(iv),
    wrapped: toB64(wrapped),
  }
}

/** Unwraps the DEK BYTES (needed for re-wrapping). null if the secret does not match. */
export async function unwrapDekBytes(entry: KeyWrap, secret: string): Promise<Uint8Array | null> {
  try {
    const kek = await deriveKek(secret, fromB64(entry.kdf.salt), entry.kdf.iterations)
    const bytes = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: cryptoBytes(fromB64(entry.iv)) },
      kek,
      cryptoBytes(fromB64(entry.wrapped)),
    )
    return new Uint8Array(bytes)
  } catch {
    return null
  }
}

/** Unwraps the DEK into a usable CryptoKey. null if the secret does not match this wrapping. */
export async function unwrapDek(entry: KeyWrap, secret: string): Promise<CryptoKey | null> {
  const bytes = await unwrapDekBytes(entry, secret)
  return bytes ? importDek(bytes) : null
}

// ---- Record sealing ----
/** Encrypted payload of a record (AES-GCM). The AAD binds the blob to `${kind}:${id}` (anti-swap). */
export interface SealedBlob {
  iv: string
  ct: string
}

/** Seals a payload (canonically serialized) under the DEK, bound to the entity by AAD = `${kind}:${id}`. */
export async function sealRecord(
  dek: CryptoKey,
  kind: string,
  id: string,
  payload: unknown,
): Promise<SealedBlob> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const aad = new TextEncoder().encode(`${kind}:${id}`)
  const pt = new TextEncoder().encode(canonicalJson(payload))
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: cryptoBytes(iv), additionalData: cryptoBytes(aad) },
    dek,
    pt,
  )
  return { iv: toB64(iv), ct: toB64(ct) }
}

/** Opens a blob sealed under the DEK. Throws if the AAD (`${kind}:${id}`), the DEK or the content do not match. */
export async function openRecord<T>(
  dek: CryptoKey,
  kind: string,
  id: string,
  blob: SealedBlob,
): Promise<T> {
  const aad = new TextEncoder().encode(`${kind}:${id}`)
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: cryptoBytes(fromB64(blob.iv)), additionalData: cryptoBytes(aad) },
    dek,
    cryptoBytes(fromB64(blob.ct)),
  )
  return JSON.parse(new TextDecoder().decode(pt)) as T
}

// ---- Key vault ----
/**
 * Vault content (excluding the singleton key): the DEK wrapped under the password of EACH user
 * (multi-caregiver) and under the recovery key. NEVER contains the DEK in cleartext.
 */
export interface VaultData {
  /**
   * Names the DEK these wraps open, random at the key's creation: two vaults with the
   * same id wrap the same key. Absent on vaults written before the facility key travelled through
   * the server; the first publication names it.
   */
  keyId?: string
  perUser: Record<string, KeyWrap>
  /** Present only when recovery is enabled for the site. */
  recovery?: KeyWrap
}

export interface CreateVaultOptions {
  recoveryEnabled?: boolean
}

/** Creates a fresh vault: random DEK wrapped under the 1st user's password; recovery optional. */
export async function createSiteVault(
  userId: string,
  password: string,
  opts: CreateVaultOptions = {},
): Promise<{ vault: VaultData; dekBytes: Uint8Array; recoveryKey?: string }> {
  const dekBytes = generateDek()
  const recoveryEnabled = opts.recoveryEnabled === true
  const vault: VaultData = {
    keyId: newUuid(),
    perUser: { [userId]: await wrapDek(dekBytes, password) },
  }
  if (!recoveryEnabled) {
    return { vault, dekBytes }
  }
  const recoveryKey = generateRecoveryKey()
  vault.recovery = await wrapDek(dekBytes, normalizeRecoveryKey(recoveryKey))
  return { vault, dekBytes, recoveryKey }
}

/**
 * Unlocks the DEK (bytes): tries the user's password wrapping, then — same input field — the normalized
 * recovery key. Returns null if no secret matches.
 */
export async function unlockDekBytes(
  vault: VaultData,
  userId: string,
  secret: string,
): Promise<Uint8Array | null> {
  const wrap = vault.perUser[userId]
  const viaPin = wrap ? await unwrapDekBytes(wrap, secret) : null
  if (viaPin) return viaPin
  if (!vault.recovery) return null
  return unwrapDekBytes(vault.recovery, normalizeRecoveryKey(secret))
}

/** Re-wraps the SAME DEK under a new password for `userId` (password change, or adding a user). */
export async function setUserWrap(
  vault: VaultData,
  dekBytes: Uint8Array,
  userId: string,
  pin: string,
): Promise<VaultData> {
  return { ...vault, perUser: { ...vault.perUser, [userId]: await wrapDek(dekBytes, pin) } }
}

// ---- Pseudonymization key (Research / RWE module) ----
/**
 * The pseudonymization key is NOT a second stored key: it is DERIVED from the DEK by HKDF-SHA256
 * (RFC 5869), with domain separation (`info`). Intended consequences:
 *  - protected by the vault EXACTLY like the DEK (the password/recovery key is required to obtain it);
 *  - STABLE FOR LIFE: a site's DEK never rotates (changing the password re-wraps the SAME DEK), so a
 *    patient keeps the same pseudonym forever (longitudinal follow-up);
 *  - PARTITIONED BY SITE: per-site DEK ⇒ the same patient has a different pseudonym from one site to
 *    another (product decision: partitioning; cross-site linkage will be handled by the OMOP warehouse);
 *  - NO vault migration (nothing new to store/wrap/recover).
 * The `v1` suffix of `info` allows a future key version without re-encrypting the database.
 */
const PSEUDONYM_HKDF_SALT = new TextEncoder().encode('kenelafia/pseudonym-salt/v1')
const PSEUDONYM_HKDF_INFO = new TextEncoder().encode('kenelafia/pseudonym/v1')
/** 120 bits of output (15 bytes → 24 base32 chars): collision unreachable, even at warehouse scale. */
const PSEUDONYM_BYTES = 15

/**
 * Derives the site's HMAC-SHA256 pseudonymization key from the DEK bytes. Non-extractable key, for
 * `sign` use only — it cannot be re-exported from the session.
 */
export async function derivePseudonymKey(dekBytes: Uint8Array): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey('raw', cryptoBytes(dekBytes), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: cryptoBytes(PSEUDONYM_HKDF_SALT),
      info: cryptoBytes(PSEUDONYM_HKDF_INFO),
    },
    ikm,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
}

/**
 * STABLE and NON-REVERSIBLE research pseudonym of a patient: `PSN-` + HMAC-SHA256(key, id) truncated
 * to 120 bits, in grouped Crockford base32. "Non-reversible" = without the key (thus without the
 * unlocked vault), one can neither guess the patient from the pseudonym (keyed HMAC, not a simple
 * enumerable hash), nor recompute a patient's pseudonym. Governed re-identification (spec §5.4)
 * remains possible LOCALLY, with the key, and must be traced by the caller. The `person:` prefix
 * separates the "person" domain from possible future pseudonyms (sample…).
 */
export async function pseudonymize(pseudonymKey: CryptoKey, patientId: string): Promise<string> {
  const msg = new TextEncoder().encode(`person:${patientId}`)
  const mac = await crypto.subtle.sign('HMAC', pseudonymKey, msg)
  const token = toBase32(new Uint8Array(mac).slice(0, PSEUDONYM_BYTES))
  return 'PSN-' + (token.match(/.{1,4}/g) ?? [token]).join('-')
}

/** Max shift of event dates in de-identification (days, toward the past). */
const EVENT_SHIFT_MAX_DAYS = 365

/**
 * STABLE, SECRET and IRREVERSIBLE date shift of a patient (export de-identification, e.g. OMOP):
 * magnitude in days within `[1, 365]` derived by HMAC-SHA256(key, `dateshift:id`). Two intended
 * properties:
 *  - IRREVERSIBLE for whoever receives the export: without the key (thus without the vault), one
 *    CANNOT recompute the shift — even knowing the published pseudonym. This is what actually breaks
 *    the exact date (unlike a shift derived from a public value).
 *  - SEPARATE domain from the pseudonym (`dateshift:` vs `person:`) → offset independent of the
 *    pseudonym (HMAC = PRF), while reusing the same session key (no new key to manage).
 * Always ≥ 1: the exact date never survives. The caller applies it TOWARD THE PAST (never a future
 * date) and the SAME shift to all of a patient's dates (intervals/order preserved).
 */
export async function deriveEventDateShiftDays(
  pseudonymKey: CryptoKey,
  patientId: string,
): Promise<number> {
  const mac = await crypto.subtle.sign(
    'HMAC',
    pseudonymKey,
    new TextEncoder().encode(`dateshift:${patientId}`),
  )
  const b = new Uint8Array(mac)
  const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0
  return (n % EVENT_SHIFT_MAX_DAYS) + 1 // [1, 365]
}

/** Session keys derived from the DEK: the DEK (sealing at rest) and the pseudonymization key. */
export interface SessionKeys {
  dek: CryptoKey
  pseudonymKey: CryptoKey
}

/** Derives the session keys in one go from the DEK bytes (login + recovery). */
export async function deriveSessionKeys(dekBytes: Uint8Array): Promise<SessionKeys> {
  return { dek: await importDek(dekBytes), pseudonymKey: await derivePseudonymKey(dekBytes) }
}
