/**
 * Password hashing shared by PWA and server (wire: `FacilityUpsertUserRequest.passwordHash`).
 * Argon2id via `hash-wasm`, OWASP interactive params; the stored hash names algorithm and cost.
 * No Node built-ins — bundled into the browser (`btoa`/`atob`, Web Crypto).
 */

import { argon2id } from 'hash-wasm'

// Irreversible: a stored hash carries its cost parameters but not its length, so changing this
// makes every stored password unverifiable and locks the whole fleet out.
const KEY_LEN = 32
/** 128 bits of salt — per-password, stored alongside the hash. */
const SALT_BYTES = 16

/**
 * Argon2id product parameters (OWASP ASVS / Cheat Sheet interactive recommendation).
 * `memory` is KiB. Raising WRITE cost later must leave {@link ARGON2ID_ACCEPT_MEMORY_KIB} /
 * {@link ARGON2ID_ACCEPT_TIME_COST} alone (or lower them only after a migration), or every older
 * hash fails verification and the fleet locks out.
 */
export const ARGON2ID_MEMORY_KIB = 19_456
export const ARGON2ID_TIME_COST = 2
export const ARGON2ID_PARALLELISM = 1
/**
 * Acceptance floor for verifying stored hashes — currently equal to write params, but a SEPARATE
 * constant so a future write-cost bump does not silently raise the floor.
 */
export const ARGON2ID_ACCEPT_MEMORY_KIB = ARGON2ID_MEMORY_KIB
export const ARGON2ID_ACCEPT_TIME_COST = ARGON2ID_TIME_COST
/** Vitest-only Argon2id cost — tiny memory so suites stay fast. */
export const ARGON2ID_TEST_MEMORY_KIB = 8
export const ARGON2ID_TEST_TIME_COST = 1

/**
 * Raised when `KENELAFIA_FAST_KDF=1` reaches a process that is not a Vitest worker.
 * Exported so the boot path can recognise it; see `isFastKdf` for why this refuses rather than
 * silently ignoring the flag.
 */
export class FastKdfOutsideTestsError extends Error {
  readonly code = 'kdf.fast_hatch_outside_tests'
  constructor(module: string) {
    super(
      `KENELAFIA_FAST_KDF=1 is set outside a Vitest run (${module}). ` +
        'Refusing to derive at the test KDF cost: that would both write ' +
        'catastrophically weak password hashes and LOWER the acceptance floor so weak hashes ' +
        'verify. Unset the variable.',
    )
    this.name = 'FastKdfOutsideTestsError'
  }
}

/** Fast KDF only when Vitest opted in; throws if the flag is set outside a test worker. */
function isFastKdf(): boolean {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  const env = proc?.env
  if (env?.['KENELAFIA_FAST_KDF'] !== '1') return false
  if (env['VITEST'] === undefined) throw new FastKdfOutsideTestsError('@kenelafia/api-contract')
  return true
}

export interface Argon2idParams {
  memory: number
  iterations: number
  parallelism: number
}

export function argon2idWriteParams(): Argon2idParams {
  if (isFastKdf()) {
    return {
      memory: ARGON2ID_TEST_MEMORY_KIB,
      iterations: ARGON2ID_TEST_TIME_COST,
      parallelism: ARGON2ID_PARALLELISM,
    }
  }
  return {
    memory: ARGON2ID_MEMORY_KIB,
    iterations: ARGON2ID_TIME_COST,
    parallelism: ARGON2ID_PARALLELISM,
  }
}

/**
 * Acceptance floor for Argon2id verification. Under the Vitest fast-KDF hatch, matches write params
 * so decoys and fixtures verify. In product code, uses the dedicated ACCEPT_* constants — never
 * `argon2idWriteParams()` — so raising write cost cannot lock older hashes out by accident.
 */
export function argon2idAcceptanceFloor(): Argon2idParams {
  if (isFastKdf()) return argon2idWriteParams()
  return {
    memory: ARGON2ID_ACCEPT_MEMORY_KIB,
    iterations: ARGON2ID_ACCEPT_TIME_COST,
    parallelism: ARGON2ID_PARALLELISM,
  }
}

/**
 * Facility / caregiver password length floor — SSOT for browser policy and bootstrap-admin
 * validation. Platform operator stays stricter (`PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH`).
 */
export const MIN_PASSWORD_LENGTH = 12
export const MAX_PASSWORD_LENGTH = 128

/**
 * Platform operator env-seed floor. Intentionally stricter than `MIN_PASSWORD_LENGTH`.
 */
export const PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH = 16

/** A stored password hash. Self-describing: `verifyPassword` needs nothing but this and the password. */
export interface PasswordHash {
  kdf: 'argon2id'
  salt: string
  hash: string
  /** Argon2id time cost. */
  iterations: number
  /** Argon2id memory in KiB. */
  memory: number
  parallelism: number
}

function toB64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let bin = ''
  for (const b of view) bin += String.fromCharCode(b)
  return btoa(bin)
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function decodeB64OrNull(s: string): Uint8Array | null {
  if (typeof s !== 'string' || s.length === 0) return null
  try {
    return fromB64(s)
  } catch {
    return null
  }
}

function isAtLeast(value: unknown, floor: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= floor
}

/**
 * KDF parameter gate shared by parse (untrusted wire/DB) and verify (fail-closed on sabotage).
 */
export function isAcceptablePasswordHash(stored: PasswordHash): boolean {
  if (stored.kdf !== 'argon2id') return false
  const floor = argon2idAcceptanceFloor()
  if (!isAtLeast(stored.iterations, floor.iterations)) return false
  if (!isAtLeast(stored.memory, floor.memory)) return false
  if (!isAtLeast(stored.parallelism, floor.parallelism)) return false
  if ((decodeB64OrNull(stored.salt)?.byteLength ?? 0) < SALT_BYTES) return false
  return decodeB64OrNull(stored.hash)?.byteLength === KEY_LEN
}

async function deriveArgon2id(
  password: string,
  salt: Uint8Array,
  params: Argon2idParams,
): Promise<string> {
  const digest = await argon2id({
    password,
    salt,
    parallelism: params.parallelism,
    iterations: params.iterations,
    memorySize: params.memory,
    hashLength: KEY_LEN,
    outputType: 'binary',
  })
  return toB64(digest)
}

function digestsEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

/** Hash a new password under Argon2id at the runtime write cost. */
export async function hashPassword(password: string): Promise<PasswordHash> {
  const salt = new Uint8Array(SALT_BYTES)
  crypto.getRandomValues(salt)
  const params = argon2idWriteParams()
  const hash = await deriveArgon2id(password, salt, params)
  return {
    kdf: 'argon2id',
    salt: toB64(salt),
    hash,
    iterations: params.iterations,
    memory: params.memory,
    parallelism: params.parallelism,
  }
}

export async function verifyPassword(password: string, stored: PasswordHash): Promise<boolean> {
  if (!isAcceptablePasswordHash(stored)) return false
  const candidate = await deriveArgon2id(password, fromB64(stored.salt), {
    memory: stored.memory,
    iterations: stored.iterations,
    parallelism: stored.parallelism,
  })
  return digestsEqual(candidate, stored.hash)
}

/** Precomputed Argon2id decoys for login timing equalisation; digest of a throwaway string. */
const LOGIN_TIMING_DECOY_PROD: PasswordHash = {
  kdf: 'argon2id',
  salt: 'wgX+498ubU+5wnwqTVBDVA==',
  hash: '35dMJb5A+tGY/oOG4oKO5w9XcQ3xA1EVWDH1tD2J7D0=',
  iterations: ARGON2ID_TIME_COST,
  memory: ARGON2ID_MEMORY_KIB,
  parallelism: ARGON2ID_PARALLELISM,
}

const LOGIN_TIMING_DECOY_FAST: PasswordHash = {
  kdf: 'argon2id',
  salt: 'wgX+498ubU+5wnwqTVBDVA==',
  hash: 'rhOeaSTKsx0VhRS9ExZsYTPE31LRyBrqZaHQf4lOgyI=',
  iterations: ARGON2ID_TEST_TIME_COST,
  memory: ARGON2ID_TEST_MEMORY_KIB,
  parallelism: ARGON2ID_PARALLELISM,
}

function loginTimingDecoy(): PasswordHash {
  return isFastKdf() ? LOGIN_TIMING_DECOY_FAST : LOGIN_TIMING_DECOY_PROD
}

/**
 * Verify `password` against a possibly-absent stored hash in ~constant time WITH RESPECT TO ACCOUNT
 * EXISTENCE. When there is no usable stored hash a decoy KDF of equal cost still runs.
 */
export async function verifyPasswordConstantTime(
  password: string,
  stored: PasswordHash | null,
): Promise<boolean> {
  if (stored !== null && isAcceptablePasswordHash(stored)) {
    return verifyPassword(password, stored)
  }
  await verifyPassword(password, loginTimingDecoy())
  return false
}

/** Narrows an untrusted value (DB row, request body) to a `PasswordHash`, or `null`. */
export function parsePasswordHash(raw: unknown): PasswordHash | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (
    o.kdf !== 'argon2id' ||
    typeof o.salt !== 'string' ||
    typeof o.hash !== 'string' ||
    typeof o.iterations !== 'number' ||
    typeof o.memory !== 'number' ||
    typeof o.parallelism !== 'number'
  ) {
    return null
  }
  const candidate: PasswordHash = {
    kdf: 'argon2id',
    salt: o.salt,
    hash: o.hash,
    iterations: o.iterations,
    memory: o.memory,
    parallelism: o.parallelism,
  }
  return isAcceptablePasswordHash(candidate) ? candidate : null
}

export type AccountPasswordIssue =
  'too-short' | 'too-long' | 'no-letter' | 'no-digit' | 'trivial' | 'breached'

/**
 * Offline deny-list at account creation (browser and server share it). Not a substitute for the
 * server-side HIBP range check — keep it small enough for the bundle.
 */
const ACCOUNT_PASSWORD_BLOCKLIST = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'passw0rd1234',
  '12345678',
  '123456789',
  '1234567890',
  '123456789012',
  '1234567890123',
  '12345678901234',
  'qwerty123456',
  'qwertyuiop12',
  'azerty123456',
  'admin1234567',
  'letmein12345',
  'welcome12345',
  'changeme1234',
  'iloveyou1234',
  'sunshine1234',
  'football1234',
  'baseball1234',
  'dragon123456',
  'master123456',
  'monkey123456',
  'shadow123456',
  'superman1234',
  'trustno1pass',
  'kenelafia',
  'kenelafia24',
  'kenelafia123',
  'kenelafia2024',
  'kenelafia2025',
  'kenelafia2026',
])

/** Strength of a new account password. `null` means acceptable. Checked at creation, not at login. */
export function accountPasswordIssue(password: string): AccountPasswordIssue | null {
  if (password.length < MIN_PASSWORD_LENGTH) return 'too-short'
  if (password.length > MAX_PASSWORD_LENGTH) return 'too-long'
  if (!/[a-zA-Z]/.test(password)) return 'no-letter'
  if (!/\d/.test(password)) return 'no-digit'
  const lower = password.toLowerCase()
  if (ACCOUNT_PASSWORD_BLOCKLIST.has(lower) || lower.includes('kenelafia')) return 'trivial'
  if (isCommonBreachedPassword(password)) return 'breached'
  return null
}

/**
 * Offline check against a fixed set of widely breached passwords (Have I Been Pwned top lists,
 * normalised). The server additionally runs the HIBP k-anonymity range API on credential writes
 * when the network is available — see `apps/sync-api/src/auth/breachedPassword.ts`.
 */
export function isCommonBreachedPassword(password: string): boolean {
  const lower = password.toLowerCase()
  if (ACCOUNT_PASSWORD_BLOCKLIST.has(lower)) return true
  if (/^(password|qwerty|azerty|admin|welcome|letmein)\d*$/i.test(password)) return true
  if (/^(1234567890|0987654321)+$/.test(password)) return true
  if (/^(.)\1{11,}$/.test(password)) return true
  return false
}
