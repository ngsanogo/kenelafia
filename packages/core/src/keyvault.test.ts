import { describe, expect, it } from 'vitest'
import {
  canonicalJson,
  createSiteVault,
  deriveKek,
  derivePseudonymKey,
  deriveSessionKeys,
  fromB64,
  generateDek,
  generateRecoveryKey,
  importDek,
  normalizeRecoveryKey,
  openRecord,
  pseudonymize,
  sealRecord,
  setUserWrap,
  sha256Hex,
  sha256HexBytes,
  toB64,
  unlockDekBytes,
  unwrapDek,
  wrapDek,
} from './keyvault'

describe('keyvault — DEK/KEK wrapping', () => {
  it('wrap then unwrap yields an equivalent DEK', async () => {
    const dek = generateDek()
    const wrap = await wrapDek(dek, '123456')
    const back = await unwrapDek(wrap, '123456')
    expect(back).not.toBeNull()
    // Equivalence proof: seal with the original, open with the unwrapped DEK.
    const blob = await sealRecord(await importDek(dek), 'Patient', 'p1', { a: 1 })
    expect(await openRecord(back!, 'Patient', 'p1', blob)).toEqual({ a: 1 })
  })

  it('a wrong secret returns null (no exception)', async () => {
    const wrap = await wrapDek(generateDek(), 'bon-code')
    expect(await unwrapDek(wrap, 'mauvais')).toBeNull()
  })
})

describe('keyvault — site vault', () => {
  it('unlocks via the user password AND via the recovery key when enabled', async () => {
    const { vault, dekBytes, recoveryKey } = await createSiteVault('u1', '123456', {
      recoveryEnabled: true,
    })
    expect(recoveryKey).toBeDefined()
    const viaPassword = await unlockDekBytes(vault, 'u1', '123456')
    const viaRecovery = await unlockDekBytes(vault, 'u1', recoveryKey!)
    expect(viaPassword).toEqual(dekBytes)
    expect(viaRecovery).toEqual(dekBytes)
  })

  it('does not generate a recovery key by default', async () => {
    const { vault, recoveryKey } = await createSiteVault('u1', '123456')
    expect(recoveryKey).toBeUndefined()
    expect(vault.recovery).toBeUndefined()
  })

  it('wrong password and wrong key → null', async () => {
    const { vault } = await createSiteVault('u1', '123456')
    expect(await unlockDekBytes(vault, 'u1', '000000')).toBeNull()
  })

  it('password change: re-wraps the SAME DEK, the old password stops working', async () => {
    const { vault, dekBytes } = await createSiteVault('u1', '123456')
    const v2 = await setUserWrap(vault, dekBytes, 'u1', 'nouveau-code')
    expect(await unlockDekBytes(v2, 'u1', 'nouveau-code')).toEqual(dekBytes)
    expect(await unlockDekBytes(v2, 'u1', '123456')).toBeNull()
  })

  it('adding a 2nd user: each opens the same DEK with their own password', async () => {
    const { vault, dekBytes } = await createSiteVault('u1', '111111')
    const v2 = await setUserWrap(vault, dekBytes, 'u2', '222222')
    expect(await unlockDekBytes(v2, 'u1', '111111')).toEqual(dekBytes)
    expect(await unlockDekBytes(v2, 'u2', '222222')).toEqual(dekBytes)
  })
})

describe('keyvault — record sealing (AES-GCM + AAD)', () => {
  it('seal then open yields the payload back', async () => {
    const dek = await importDek(generateDek())
    const blob = await sealRecord(dek, 'Patient', 'p1', { family: 'Traoré', given: ['Awa'] })
    expect(await openRecord(dek, 'Patient', 'p1', blob)).toEqual({ family: 'Traoré', given: ['Awa'] })
  })

  it('the blob contains no plaintext', async () => {
    const dek = await importDek(generateDek())
    const blob = await sealRecord(dek, 'Patient', 'p1', { family: 'Traoré' })
    expect(JSON.stringify(blob)).not.toContain('Traoré')
  })

  it('AAD: opening with a wrong kind or id fails (anti-swap of blobs between rows)', async () => {
    const dek = await importDek(generateDek())
    const blob = await sealRecord(dek, 'Patient', 'p1', { x: 1 })
    await expect(openRecord(dek, 'Patient', 'p2', blob)).rejects.toBeTruthy()
    await expect(openRecord(dek, 'Observation', 'p1', blob)).rejects.toBeTruthy()
  })

  it('another DEK cannot open the blob', async () => {
    const dek2 = await importDek(generateDek())
    const blob = await sealRecord(await importDek(generateDek()), 'Patient', 'p1', { x: 1 })
    await expect(openRecord(dek2, 'Patient', 'p1', blob)).rejects.toBeTruthy()
  })
})

describe('keyvault — pseudonymization (Research module)', () => {
  const PID = '11111111-2222-3333-4444-555555555555'

  it('STABLE: same patient + same key (site) → always the same pseudonym', async () => {
    const dekBytes = generateDek()
    const k1 = await derivePseudonymKey(dekBytes)
    const k2 = await derivePseudonymKey(dekBytes) // re-derived key (e.g. new session)
    expect(await pseudonymize(k1, PID)).toBe(await pseudonymize(k2, PID))
  })

  it('COLLISION-FREE: two distinct patients → two distinct pseudonyms', async () => {
    const key = await derivePseudonymKey(generateDek())
    const a = await pseudonymize(key, PID)
    const b = await pseudonymize(key, '99999999-8888-7777-6666-555555555555')
    expect(a).not.toBe(b)
  })

  it('NON-REVERSIBLE: the pseudonym does not leak the patient identifier', async () => {
    const key = await derivePseudonymKey(generateDek())
    const psn = await pseudonymize(key, PID)
    expect(psn).not.toContain(PID)
    expect(psn.replace(/-/g, '')).not.toContain(PID.replace(/-/g, ''))
  })

  it('KEY-DEPENDENT: without the right key, the pseudonym is not recomputable', async () => {
    // Two DEKs = two keys: the same patient gets different pseudonyms → a third party without the
    // key can neither recompute nor link the pseudonyms (protects the export against re-identification).
    const psnA = await pseudonymize(await derivePseudonymKey(generateDek()), PID)
    const psnB = await pseudonymize(await derivePseudonymKey(generateDek()), PID)
    expect(psnA).not.toBe(psnB)
  })

  it('PARTITIONED BY SITE: two vaults (sites) → different pseudonyms for the same patient', async () => {
    const s1 = await createSiteVault('u1', '123456')
    const s2 = await createSiteVault('u1', '123456')
    const p1 = await pseudonymize(await derivePseudonymKey(s1.dekBytes), PID)
    const p2 = await pseudonymize(await derivePseudonymKey(s2.dekBytes), PID)
    expect(p1).not.toBe(p2)
  })

  it('FORMAT: PSN- prefix then Crockford base32 grouped in 4s (without I/L/O/U)', async () => {
    const psn = await pseudonymize(await derivePseudonymKey(generateDek()), PID)
    expect(psn).toMatch(/^PSN-[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4})*$/)
  })

  it('deriveSessionKeys: working DEK + consistent pseudonymization key', async () => {
    const dekBytes = generateDek()
    const { dek, pseudonymKey } = await deriveSessionKeys(dekBytes)
    // The derived DEK seals/opens as expected…
    const blob = await sealRecord(dek, 'Patient', 'p1', { ok: true })
    expect(await openRecord(dek, 'Patient', 'p1', blob)).toEqual({ ok: true })
    // …and its pseudonymization key gives the SAME pseudonym as direct derivation (SSOT).
    expect(await pseudonymize(pseudonymKey, PID)).toBe(
      await pseudonymize(await derivePseudonymKey(dekBytes), PID),
    )
  })
})

/**
 * The fast-KDF hatch is fail-CLOSED outside Vitest.
 *
 * Sibling of the guard in `@kenelafia/api-contract`'s `password.ts`. The stake differs: there the
 * hatch would weaken the hash that PROVES a password; here it weakens the KEK that WRAPS the site
 * DEK, so an offline attacker holding the IndexedDB file would brute-force 600x cheaper and every
 * sealed record is the prize. Both directions are proven.
 */
describe('KENELAFIA_FAST_KDF hatch (KEK derivation)', () => {
  const procEnv = (): Record<string, string | undefined> =>
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}

  const withEnv = async (patch: Record<string, string | undefined>, fn: () => Promise<void>) => {
    const saved = new Map<string, string | undefined>()
    for (const [k, v] of Object.entries(patch)) {
      saved.set(k, procEnv()[k])
      if (v === undefined) delete procEnv()[k]
      else procEnv()[k] = v
    }
    try {
      await fn()
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete procEnv()[k]
        else procEnv()[k] = v
      }
    }
  }

  it('derives a KEK normally inside a Vitest worker', async () => {
    await withEnv({ KENELAFIA_FAST_KDF: '1', VITEST: 'true' }, async () => {
      await expect(deriveKek('correct horse battery staple', new Uint8Array(16))).resolves.toBeDefined()
    })
  })

  it('REFUSES to derive when the flag is set without VITEST — the production leak', async () => {
    await withEnv({ KENELAFIA_FAST_KDF: '1', VITEST: undefined }, async () => {
      await expect(deriveKek('correct horse battery staple', new Uint8Array(16))).rejects.toThrow(
        /outside a Vitest run/,
      )
    })
  })
})

/**
 * The PURE primitives of this module — base64, canonical JSON, the SHA-256 fingerprints and the
 * recovery-key handling. The suite above exercises them all indirectly, through wrapping and
 * sealing, which cannot catch a mutation that breaks encode and decode the same way: a round trip
 * still succeeds when the same broken function does both ends.
 */
describe('keyvault — the pure primitives, checked directly rather than through a round trip', () => {
  it('base64-encodes against known vectors, not against its own decoder', () => {
    // Written by hand (RFC 4648 test vectors) — a round trip cannot tell a correct codec from a
    // consistently wrong one.
    expect(toB64(new TextEncoder().encode('f'))).toBe('Zg==')
    expect(toB64(new TextEncoder().encode('fo'))).toBe('Zm8=')
    expect(toB64(new TextEncoder().encode('foobar'))).toBe('Zm9vYmFy')
    expect(toB64(new Uint8Array([0, 255, 128]))).toBe('AP+A')
    expect(new TextDecoder().decode(fromB64('Zm9vYmFy'))).toBe('foobar')
    expect([...fromB64('AP+A')]).toEqual([0, 255, 128])
  })

  it('accepts an ArrayBuffer as readily as a view', () => {
    const bytes = new Uint8Array([1, 2, 3])
    expect(toB64(bytes.buffer)).toBe(toB64(bytes))
  })

  it('canonicalises object keys recursively while leaving array ORDER alone', () => {
    // Key order must not change the bytes: that is what makes a signature comparable.
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
    expect(canonicalJson({ z: { y: 1, x: 2 } })).toBe('{"z":{"x":2,"y":1}}')
    expect(canonicalJson({ a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}]}')
    // Array order IS meaningful — sorting it would hide a real change (the sealed
    // payload entry). Two different orders must serialise differently.
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]))
    expect(canonicalJson('x')).toBe('"x"')
  })

  it('fingerprints with SHA-256 against the published vector', () => {
    // The empty-string digest, so the hash is proven to be SHA-256 and not merely stable.
    return Promise.all([
      expect(sha256Hex('')).resolves.toBe(
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      ),
      expect(sha256Hex('abc')).resolves.toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      ),
      // Same input as bytes must give the same fingerprint — the two entry points are one hash.
      expect(sha256HexBytes(new TextEncoder().encode('abc'))).resolves.toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      ),
      expect(sha256HexBytes(new TextEncoder().encode('abc').buffer)).resolves.toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      ),
    ])
  })

  it('zero-pads every hex byte — a digest is 64 characters, always', async () => {
    // Dropping the padStart is invisible on most inputs and silently shortens the fingerprint on
    // any digest containing a byte below 0x10.
    for (const text of ['', 'abc', 'kenelafia', 'a'.repeat(1000)]) {
      expect((await sha256Hex(text)).length, text.slice(0, 12)).toBe(64)
    }
  })

  /**
   * A recovery key is transcribed BY HAND, off-device, by someone who has lost their password. The
   * normalisation is what makes that transcription forgiving; if it stops folding a character, the
   * clinician holds a correct key that the product rejects, and the vault is gone.
   */
  describe('normalizeRecoveryKey — hand transcription has to survive', () => {
    it('folds the ambiguous glyphs Crockford base32 excludes', () => {
      expect(normalizeRecoveryKey('O0o')).toBe('000')
      expect(normalizeRecoveryKey('IiLl1')).toBe('11111')
    })

    it('upper-cases BEFORE folding, so a lowercase o and l fold too', () => {
      // Order-sensitive: folding first would leave a lowercase `o` untouched, then upper-case it
      // back to `O` — a character the alphabet does not contain, and an unusable key.
      expect(normalizeRecoveryKey('o')).toBe('0')
      expect(normalizeRecoveryKey('l')).toBe('1')
      expect(normalizeRecoveryKey('i')).toBe('1')
    })

    it('drops separators and whitespace last, keeping every alphanumeric', () => {
      expect(normalizeRecoveryKey('ABCD-EFGH 2345')).toBe('ABCDEFGH2345')
      expect(normalizeRecoveryKey('  a b-c_d  ')).toBe('ABCD')
      expect(normalizeRecoveryKey('')).toBe('')
      expect(normalizeRecoveryKey('----')).toBe('')
    })

    it('is idempotent — normalising an already-normal key changes nothing', () => {
      const once = normalizeRecoveryKey('o0i1L-abcd')
      expect(normalizeRecoveryKey(once)).toBe(once)
    })
  })

  describe('generateRecoveryKey — 160 bits a human can read back', () => {
    it('emits 32 Crockford characters grouped in fours', () => {
      const key = generateRecoveryKey()
      expect(key).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){7}$/)
      // 20 random bytes → 160 bits → exactly 32 base32 characters, so no trailing partial group.
      expect(key.replace(/-/g, '')).toHaveLength(32)
    })

    it('never emits the glyphs the alphabet excludes, so transcription stays unambiguous', () => {
      for (let i = 0; i < 40; i++) {
        expect(generateRecoveryKey()).not.toMatch(/[ILOU]/)
      }
    })

    it('survives its own normalisation unchanged apart from the separators', () => {
      const key = generateRecoveryKey()
      expect(normalizeRecoveryKey(key)).toBe(key.replace(/-/g, ''))
    })

    it('is different every time — 40 draws, 40 distinct keys', () => {
      const seen = new Set(Array.from({ length: 40 }, () => generateRecoveryKey()))
      expect(seen.size).toBe(40)
    })
  })
})
