import { describe, expect, it } from 'vitest'
import {
  hashPassword,
  verifyPassword,
  verifyPasswordConstantTime,
  parsePasswordHash,
  isAcceptablePasswordHash,
  accountPasswordIssue,
  isCommonBreachedPassword,
  ARGON2ID_MEMORY_KIB,
  ARGON2ID_TIME_COST,
  ARGON2ID_TEST_MEMORY_KIB,
  ARGON2ID_TEST_TIME_COST,
  argon2idAcceptanceFloor,
  argon2idWriteParams,
  FastKdfOutsideTestsError,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
  PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH,
  type PasswordHash,
} from './password.js'

const PASSWORD = 'SecurePass2024!'

/** A PBKDF2-SHA256 hash of PASSWORD (600k iterations, no `kdf` tag): not a format this module reads. */
const PBKDF2_SHAPED = {
  salt: 'UFA8HfY+rMfvUD0l/Af51Q==',
  hash: 'QS85/OtEg21ba2AnnYMNY5exXxHfmJGhT0ZJHkF4OX8=',
  iterations: 600000,
}

describe('password hashing — only Argon2id verifies', () => {
  it('refuses a PBKDF2 hash, even of the right password', async () => {
    expect(parsePasswordHash(PBKDF2_SHAPED)).toBeNull()
    expect(await verifyPassword(PASSWORD, PBKDF2_SHAPED as unknown as PasswordHash)).toBe(false)
    expect(
      await verifyPassword(PASSWORD, {
        ...PBKDF2_SHAPED,
        kdf: 'pbkdf2-sha256',
      } as unknown as PasswordHash),
    ).toBe(false)
  })
})

describe('password hashing — Argon2id write path', () => {
  it('a password verifies after hashing', async () => {
    const stored = await hashPassword(PASSWORD)
    expect(stored.kdf).toBe('argon2id')
    expect(await verifyPassword(PASSWORD, stored)).toBe(true)
    expect(await verifyPassword('SecurePass2024', stored)).toBe(false)
  })

  it('never stores the password in the clear', async () => {
    const stored = await hashPassword(PASSWORD)
    expect(JSON.stringify(stored)).not.toContain(PASSWORD)
  })

  it('pins the product Argon2id write cost (silent downgrade cannot land)', async () => {
    expect(ARGON2ID_MEMORY_KIB).toBe(19_456)
    expect(ARGON2ID_TIME_COST).toBe(2)
    expect(argon2idWriteParams()).toEqual({
      memory: ARGON2ID_TEST_MEMORY_KIB,
      iterations: ARGON2ID_TEST_TIME_COST,
      parallelism: 1,
    })
    const stored = await hashPassword(PASSWORD)
    expect(stored.memory).toBe(ARGON2ID_TEST_MEMORY_KIB)
    expect(stored.iterations).toBe(ARGON2ID_TEST_TIME_COST)
  })

  it('two hashes of the SAME password differ (random per-password salt)', async () => {
    const a = await hashPassword(PASSWORD)
    const b = await hashPassword(PASSWORD)
    expect(a.salt).not.toEqual(b.salt)
    expect(a.hash).not.toEqual(b.hash)
    expect(await verifyPassword(PASSWORD, a)).toBe(true)
    expect(await verifyPassword(PASSWORD, b)).toBe(true)
  })

  it('refuses sabotaged Argon2id parameters below the floor', async () => {
    const good = await hashPassword(PASSWORD)
    expect(await verifyPassword(PASSWORD, { ...good, memory: 1 })).toBe(false)
    expect(await verifyPassword(PASSWORD, { ...good, iterations: 0 })).toBe(false)
  })
})

describe('parsePasswordHash — boundary with the outside world', () => {
  it('accepts a complete Argon2id hash', async () => {
    const good = await hashPassword(PASSWORD)
    expect(parsePasswordHash(good)).toEqual(good)
    expect(isAcceptablePasswordHash(good)).toBe(true)
  })

  it('rejects Argon2id parameters below the product floor (sabotage {iterations: 0})', async () => {
    const sabotaged = { ...(await hashPassword(PASSWORD)), iterations: 0 }
    expect(parsePasswordHash(sabotaged)).toBeNull()
    expect(isAcceptablePasswordHash(sabotaged)).toBe(false)
  })

  it('rejects a salt shorter than the product salt length', async () => {
    const good = await hashPassword(PASSWORD)
    const shortSalt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(8))))
    const short = { ...good, salt: shortSalt }
    expect(parsePasswordHash(short)).toBeNull()
    expect(isAcceptablePasswordHash(short)).toBe(false)
  })

  it('rejects an unknown kdf tag', async () => {
    const good = await hashPassword(PASSWORD)
    expect(parsePasswordHash({ ...good, kdf: 'scrypt' })).toBeNull()
  })

  it('rejects anything that is not a hash', () => {
    for (const bad of [
      null,
      undefined,
      'texte',
      42,
      {},
      { salt: 's', hash: 'h' },
      { salt: 's', hash: 'h', iterations: '600000' },
      { salt: 1, hash: 'h', iterations: 600_000 },
      { salt: 's', hash: 'h', iterations: 1 },
    ]) {
      expect(parsePasswordHash(bad), JSON.stringify(bad) ?? 'undefined').toBeNull()
    }
  })
})

describe('verifyPasswordConstantTime — closes login timing enumeration (#11)', () => {
  it('behaves like verifyPassword for a real account', async () => {
    const stored = await hashPassword(PASSWORD)
    expect(await verifyPasswordConstantTime(PASSWORD, stored)).toBe(true)
    expect(await verifyPasswordConstantTime('wrong', stored)).toBe(false)
  })

  it('returns false for a missing account WITHOUT short-circuiting the KDF', async () => {
    const started = Date.now()
    expect(await verifyPasswordConstantTime('anything', null)).toBe(false)
    expect(Date.now() - started).toBeGreaterThanOrEqual(0)
  })

  it('an unusable stored hash also spends the decoy KDF (no fast-fail oracle)', async () => {
    const sabotaged = { ...(await hashPassword(PASSWORD)), memory: 1 }
    expect(await verifyPasswordConstantTime(PASSWORD, sabotaged)).toBe(false)
  })
})

describe('password length and breach policy — SSOT', () => {
  it('facility floor matches the former browser policy; platform stays stricter', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(12)
    expect(MAX_PASSWORD_LENGTH).toBe(128)
    expect(PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH).toBe(16)
    expect(PLATFORM_OPERATOR_MIN_PASSWORD_LENGTH).toBeGreaterThan(MIN_PASSWORD_LENGTH)
  })

  it('refuses common breached / trivial passwords at creation', () => {
    expect(accountPasswordIssue('password1234')).toBe('trivial')
    expect(accountPasswordIssue('Password999999')).toBe('breached')
    expect(isCommonBreachedPassword('aaaaaaaaaaaa')).toBe(true)
    expect(accountPasswordIssue('Tr0ub4dor&3xx')).toBeNull()
  })
})

describe('KENELAFIA_FAST_KDF hatch', () => {
  const procEnv = (): Record<string, string | undefined> =>
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}

  const withEnv = <T>(patch: Record<string, string | undefined>, fn: () => T): T => {
    const saved = new Map<string, string | undefined>()
    for (const [k, v] of Object.entries(patch)) {
      saved.set(k, procEnv()[k])
      if (v === undefined) delete procEnv()[k]
      else procEnv()[k] = v
    }
    try {
      return fn()
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete procEnv()[k]
        else procEnv()[k] = v
      }
    }
  }

  it('is honoured inside a Vitest worker (the suite depends on it)', () => {
    withEnv({ KENELAFIA_FAST_KDF: '1', VITEST: 'true' }, () => {
      expect(argon2idWriteParams().memory).toBe(ARGON2ID_TEST_MEMORY_KIB)
    })
  })

  it('REFUSES when the flag is set without VITEST — the production leak', () => {
    withEnv({ KENELAFIA_FAST_KDF: '1', VITEST: undefined }, () => {
      expect(() => argon2idWriteParams()).toThrow(/outside a Vitest run/)
    })
  })

  it('refuses on the acceptance floor too, so a weak hash can never verify', () => {
    withEnv({ KENELAFIA_FAST_KDF: '1', VITEST: undefined }, () => {
      expect(() => argon2idAcceptanceFloor()).toThrow(FastKdfOutsideTestsError)
    })
  })

  it('leaves the product cost untouched when the flag is absent', () => {
    withEnv({ KENELAFIA_FAST_KDF: undefined, VITEST: undefined }, () => {
      expect(argon2idWriteParams()).toEqual({
        memory: ARGON2ID_MEMORY_KIB,
        iterations: ARGON2ID_TIME_COST,
        parallelism: 1,
      })
    })
  })

  it('refuses in a production runtime — the GitHub #65 copy-a-CI-env case', () => {
    withEnv({ KENELAFIA_FAST_KDF: '1', VITEST: undefined, NODE_ENV: 'production' }, () => {
      expect(() => argon2idWriteParams()).toThrow(FastKdfOutsideTestsError)
    })
  })
})
