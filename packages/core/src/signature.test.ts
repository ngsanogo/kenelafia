import { describe, expect, it } from 'vitest'
import {
  generateSigningKeyPair,
  importPrivateKey,
  importPublicKey,
  keyFingerprint,
  signText,
  verifyText,
  verifyBytes,
  SIGNING_ALGORITHM,
} from './signature'

describe('Asymmetric ECDSA P-256 signature (step 1.4)', () => {
  it('signs and verifies a round-trip', async () => {
    const { publicJwk, privateJwk } = await generateSigningKeyPair()
    const priv = await importPrivateKey(privateJwk)
    const pub = await importPublicKey(publicJwk)
    const sig = await signText(priv, 'contenu clinique canonique')
    expect(await verifyText(pub, sig, 'contenu clinique canonique')).toBe(true)
  })

  it('rejects a TAMPERED message (a single letter changes)', async () => {
    const { publicJwk, privateJwk } = await generateSigningKeyPair()
    const priv = await importPrivateKey(privateJwk)
    const pub = await importPublicKey(publicJwk)
    const sig = await signText(priv, 'TA 145/95 protéinurie 1+')
    expect(await verifyText(pub, sig, 'TA 145/95 protéinurie 2+')).toBe(false)
  })

  it('rejects a TAMPERED signature', async () => {
    const { publicJwk, privateJwk } = await generateSigningKeyPair()
    const priv = await importPrivateKey(privateJwk)
    const pub = await importPublicKey(publicJwk)
    const sig = await signText(priv, 'message')
    const tampered = (sig.startsWith('A') ? 'B' : 'A') + sig.slice(1)
    expect(await verifyText(pub, tampered, 'message')).toBe(false)
  })

  it('rejects a signature produced by ANOTHER key', async () => {
    const a = await generateSigningKeyPair()
    const b = await generateSigningKeyPair()
    const privA = await importPrivateKey(a.privateJwk)
    const pubB = await importPublicKey(b.publicJwk)
    const sig = await signText(privA, 'message')
    expect(await verifyText(pubB, sig, 'message')).toBe(false)
  })

  it('never throws on an unreadable signature (invalid base64/length) → false', async () => {
    const { publicJwk } = await generateSigningKeyPair()
    const pub = await importPublicKey(publicJwk)
    const data = new TextEncoder().encode('x')
    expect(await verifyBytes(pub, 'pas-du-base64!!', data)).toBe(false)
    expect(await verifyBytes(pub, '', data)).toBe(false)
    expect(await verifyBytes(pub, 'QUJD', data)).toBe(false) // valid base64 but wrong length
  })

  it('the key fingerprint is STABLE and independent of ancillary JWK fields', async () => {
    const { publicJwk } = await generateSigningKeyPair()
    const fp1 = await keyFingerprint(publicJwk)
    const withNoise: JsonWebKey = { ...publicJwk, ext: true, key_ops: ['verify'], use: 'sig' }
    const fp2 = await keyFingerprint(withNoise)
    expect(fp2).toBe(fp1)
    expect(fp1).toMatch(/^[0-9a-f]{64}$/)
  })

  it('two distinct keys have distinct fingerprints', async () => {
    const a = await generateSigningKeyPair()
    const b = await generateSigningKeyPair()
    expect(await keyFingerprint(a.publicJwk)).not.toBe(await keyFingerprint(b.publicJwk))
  })

  it('imports a public key even from a full JWK (private component ignored)', async () => {
    const { privateJwk, publicJwk } = await generateSigningKeyPair()
    const pub = await importPublicKey(privateJwk)
    const priv = await importPrivateKey(privateJwk)
    const sig = await signText(priv, 'ok')
    expect(await verifyText(pub, sig, 'ok')).toBe(true)
    expect(await keyFingerprint(privateJwk)).toBe(await keyFingerprint(publicJwk))
  })

  it('the algorithm identifier is fixed', () => {
    expect(SIGNING_ALGORITHM).toBe('ECDSA-P256-SHA256')
  })
})
