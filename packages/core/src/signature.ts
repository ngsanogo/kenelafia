/**
 * ECDSA P-256 / SHA-256 via Web Crypto (not Ed25519: missing on older Android `crypto.subtle`).
 * Private keys stay offline in author tooling; the app only verifies with embedded public anchors.
 * Signatures are raw `r||s` (64 bytes), base64, bound to {@link SIGNING_ALGORITHM}.
 */
import { fromB64, sha256Hex, toB64, canonicalJson } from './keyvault'

/** See `cryptoBytes` in keyvault.ts — length-allocated so both the DOM and server libs accept it. */
function cryptoBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

/** Algorithm identifier bound in each signed document (anti-confusion/downgrade). */
export const SIGNING_ALGORITHM = 'ECDSA-P256-SHA256' as const
export type SigningAlgorithm = typeof SIGNING_ALGORITHM

const EC_KEY_PARAMS = { name: 'ECDSA', namedCurve: 'P-256' } as const
const EC_SIGN_PARAMS = { name: 'ECDSA', hash: 'SHA-256' } as const

/** Key pair in JWK format (portable JSON): the public one is embedded, the private one stays offline. */
export interface SigningKeyPairJwk {
  publicJwk: JsonWebKey
  privateJwk: JsonWebKey
}

/**
 * Exportable ECDSA P-256 key pair for author tooling only — never called in the app.
 * Replace the DEV key in a genuine security ceremony (stop point §7-B).
 */
export async function generateSigningKeyPair(): Promise<SigningKeyPairJwk> {
  const pair = await crypto.subtle.generateKey(EC_KEY_PARAMS, true, ['sign', 'verify'])
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  return { publicJwk, privateJwk }
}

/** Imports a PUBLIC verification key from its JWK. Throws if the JWK is malformed. */
export function importPublicKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', publicOnly(jwk), EC_KEY_PARAMS, true, ['verify'])
}

/** Imports a PRIVATE signing key from its JWK (author tooling only). */
export function importPrivateKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', jwk, EC_KEY_PARAMS, false, ['sign'])
}

/** Signs bytes; returns the `r||s` signature in base64. */
async function signBytes(privateKey: CryptoKey, data: Uint8Array): Promise<string> {
  const sig = await crypto.subtle.sign(EC_SIGN_PARAMS, privateKey, cryptoBytes(data))
  return toB64(sig)
}

/** Verify `r||s` (base64); never throws — anomalies return `false`. */
export async function verifyBytes(
  publicKey: CryptoKey,
  signatureB64: string,
  data: Uint8Array,
): Promise<boolean> {
  try {
    const sig = fromB64(signatureB64)
    return await crypto.subtle.verify(EC_SIGN_PARAMS, publicKey, cryptoBytes(sig), cryptoBytes(data))
  } catch {
    return false
  }
}

/** Signs a string (UTF-8) — convenience for canonical text documents. */
export function signText(privateKey: CryptoKey, text: string): Promise<string> {
  return signBytes(privateKey, new TextEncoder().encode(text))
}

/** Verifies the signature of a string (UTF-8). Never throws (cf. {@link verifyBytes}). */
export function verifyText(publicKey: CryptoKey, signatureB64: string, text: string): Promise<boolean> {
  return verifyBytes(publicKey, signatureB64, new TextEncoder().encode(text))
}

/**
 * Public-key fingerprint (`keyId`): SHA-256 hex of `{crv, kty, x, y}` only — ignore ancillary
 * JWK fields. Reject unknown `keyId` (anti attacker-supplied key).
 */
export function keyFingerprint(publicJwk: JsonWebKey): Promise<string> {
  return sha256Hex(canonicalJson(publicOnly(publicJwk)))
}

/** Projects a JWK onto only its PUBLIC fields — never a private component `d` in an anchor. */
function publicOnly(jwk: JsonWebKey): JsonWebKey {
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }
}
