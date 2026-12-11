import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type pg from 'pg'

vi.mock('../db/db.js', () => ({
  withTenant: (_pool: unknown, _siteId: string, fn: (client: pg.PoolClient) => unknown) =>
    fn({
      query: (...args: unknown[]) =>
        (globalThis as { __waQuery?: (...a: unknown[]) => unknown }).__waQuery?.(...args),
    } as unknown as pg.PoolClient),
}))

vi.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: vi.fn(async () => ({
    challenge: 'reg-challenge',
    rp: { name: 'Kenelafia', id: 'app.example' },
    user: { id: 'u', name: 'admin', displayName: 'Admin' },
  })),
  generateAuthenticationOptions: vi.fn(async () => ({
    challenge: 'auth-challenge',
    allowCredentials: [],
  })),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}))

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import {
  beginWebAuthnAuthentication,
  beginWebAuthnRegistration,
  deleteWebAuthnCredential,
  finishWebAuthnAuthentication,
  finishWebAuthnRegistration,
  listWebAuthnCredentials,
  resolveWebAuthnRp,
  userHasWebAuthn,
} from './webauthn.js'

function setQuery(impl: (...args: unknown[]) => unknown): void {
  ;(globalThis as { __waQuery?: (...a: unknown[]) => unknown }).__waQuery = impl
}

describe('webauthn', () => {
  const prevId = process.env.WEBAUTHN_RP_ID
  const prevOrigin = process.env.WEBAUTHN_ORIGIN
  const pool = { query: vi.fn() } as unknown as pg.Pool

  beforeEach(() => {
    vi.clearAllMocks()
    setQuery(async () => ({ rows: [], rowCount: 0 }))
  })

  afterEach(() => {
    if (prevId === undefined) delete process.env.WEBAUTHN_RP_ID
    else process.env.WEBAUTHN_RP_ID = prevId
    if (prevOrigin === undefined) delete process.env.WEBAUTHN_ORIGIN
    else process.env.WEBAUTHN_ORIGIN = prevOrigin
    delete (globalThis as { __waQuery?: unknown }).__waQuery
  })

  describe('resolveWebAuthnRp', () => {
    it('refuses when RP ID or origin is missing (fail-closed)', () => {
      delete process.env.WEBAUTHN_RP_ID
      delete process.env.WEBAUTHN_ORIGIN
      expect(resolveWebAuthnRp()).toBeNull()
      process.env.WEBAUTHN_RP_ID = 'app.example'
      expect(resolveWebAuthnRp()).toBeNull()
    })

    it('returns the configured relying party when both are set', () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      expect(resolveWebAuthnRp()).toEqual({
        rpID: 'app.example',
        rpName: 'Kenelafia',
        origin: 'https://app.example',
      })
    })
  })

  describe('begin / finish registration', () => {
    it('begin refuses closed when RP is unset', async () => {
      delete process.env.WEBAUTHN_RP_ID
      delete process.env.WEBAUTHN_ORIGIN
      await expect(beginWebAuthnRegistration(pool, { siteId: 's', userId: 'u' })).resolves.toEqual({
        ok: false,
        code: 'auth.webauthn_unavailable',
      })
      expect(generateRegistrationOptions).not.toHaveBeenCalled()
    })

    it('begin issues options and stores a challenge when RP is set', async () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      const queries: string[] = []
      setQuery(async (sql: unknown) => {
        queries.push(String(sql))
        return String(sql).includes('FROM facility_users')
          ? { rows: [{ username: 'admin', name: 'Admin' }], rowCount: 1 }
          : { rows: [], rowCount: 0 }
      })
      await expect(beginWebAuthnRegistration(pool, { siteId: 's', userId: 'u' })).resolves.toEqual({
        ok: true,
        options: expect.objectContaining({ challenge: 'reg-challenge' }),
      })
      expect(generateRegistrationOptions).toHaveBeenCalled()
      expect(queries.some((q) => q.includes('INSERT INTO facility_webauthn_challenges'))).toBe(true)
    })

    it('begin refuses an account it cannot find, and stores no challenge', async () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      const queries: string[] = []
      setQuery(async (sql: unknown) => {
        queries.push(String(sql))
        return { rows: [], rowCount: 0 }
      })
      await expect(beginWebAuthnRegistration(pool, { siteId: 's', userId: 'u' })).resolves.toEqual({
        ok: false,
        code: 'user.not_found',
      })
      expect(generateRegistrationOptions).not.toHaveBeenCalled()
      expect(queries.some((q) => q.includes('INSERT INTO facility_webauthn_challenges'))).toBe(false)
    })

    it('finish refuses when RP is unset or the challenge is empty', async () => {
      delete process.env.WEBAUTHN_RP_ID
      delete process.env.WEBAUTHN_ORIGIN
      await expect(
        finishWebAuthnRegistration(pool, {
          siteId: 's',
          userId: 'u',
          challenge: 'x',
          response: {} as never,
        }),
      ).resolves.toEqual({ ok: false, code: 'auth.webauthn_unavailable' })

      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      await expect(
        finishWebAuthnRegistration(pool, {
          siteId: 's',
          userId: 'u',
          challenge: '',
          response: {} as never,
        }),
      ).resolves.toEqual({ ok: false, code: 'auth.webauthn_failed' })
    })

    it('finish refuses when the challenge was not stored', async () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      setQuery(async () => ({ rows: [], rowCount: 0 }))
      await expect(
        finishWebAuthnRegistration(pool, {
          siteId: 's',
          userId: 'u',
          challenge: 'missing',
          response: {} as never,
        }),
      ).resolves.toEqual({ ok: false, code: 'auth.webauthn_failed' })
      expect(verifyRegistrationResponse).not.toHaveBeenCalled()
    })

    it('finish stores the credential when verification succeeds', async () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      setQuery(async (sql: unknown) => {
        const s = String(sql)
        if (s.includes('DELETE FROM facility_webauthn_challenges')) return { rows: [], rowCount: 1 }
        return { rows: [], rowCount: 1 }
      })
      vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce({
        verified: true,
        registrationInfo: {
          credential: {
            id: 'cred-1',
            publicKey: new Uint8Array([1, 2, 3]),
            counter: 0,
            transports: ['internal'],
          },
          credentialBackedUp: true,
        },
      } as never)

      await expect(
        finishWebAuthnRegistration(pool, {
          siteId: 's',
          userId: 'u',
          challenge: 'reg-challenge',
          response: { id: 'cred-1' } as never,
        }),
      ).resolves.toEqual({ ok: true, credentialId: 'cred-1' })
    })

    it('finish maps a thrown verifier to webauthn_failed', async () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      setQuery(async () => ({ rows: [], rowCount: 1 }))
      vi.mocked(verifyRegistrationResponse).mockRejectedValueOnce(new Error('bad attestation'))
      await expect(
        finishWebAuthnRegistration(pool, {
          siteId: 's',
          userId: 'u',
          challenge: 'reg-challenge',
          response: {} as never,
        }),
      ).resolves.toEqual({ ok: false, code: 'auth.webauthn_failed' })
    })
  })

  describe('begin / finish authentication', () => {
    it('begin refuses closed when RP is unset', async () => {
      delete process.env.WEBAUTHN_RP_ID
      delete process.env.WEBAUTHN_ORIGIN
      await expect(beginWebAuthnAuthentication(pool, { siteId: 's', userId: 'u' })).resolves.toEqual({
        ok: false,
        code: 'auth.webauthn_unavailable',
      })
    })

    it('begin refuses when the person has no passkey', async () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      setQuery(async () => ({ rows: [], rowCount: 0 }))
      await expect(beginWebAuthnAuthentication(pool, { siteId: 's', userId: 'u' })).resolves.toEqual({
        ok: false,
        code: 'auth.webauthn_failed',
      })
      expect(generateAuthenticationOptions).not.toHaveBeenCalled()
    })

    it('begin issues options when at least one credential exists', async () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      setQuery(async (sql: unknown) => {
        if (String(sql).includes('SELECT credential_id')) {
          return { rows: [{ credential_id: 'cred-1', transports: ['internal'] }], rowCount: 1 }
        }
        return { rows: [], rowCount: 1 }
      })
      await expect(beginWebAuthnAuthentication(pool, { siteId: 's', userId: 'u' })).resolves.toEqual({
        ok: true,
        options: expect.objectContaining({ challenge: 'auth-challenge' }),
      })
      expect(generateAuthenticationOptions).toHaveBeenCalled()
    })

    it('finish refuses when RP is unset or the challenge is unknown', async () => {
      delete process.env.WEBAUTHN_RP_ID
      delete process.env.WEBAUTHN_ORIGIN
      await expect(
        finishWebAuthnAuthentication(pool, {
          siteId: 's',
          userId: 'u',
          challenge: 'x',
          response: { id: 'cred-1' } as never,
        }),
      ).resolves.toEqual({ ok: false, code: 'auth.webauthn_unavailable' })

      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      setQuery(async () => ({ rows: [], rowCount: 0 }))
      await expect(
        finishWebAuthnAuthentication(pool, {
          siteId: 's',
          userId: 'u',
          challenge: 'missing',
          response: { id: 'cred-1' } as never,
        }),
      ).resolves.toEqual({ ok: false, code: 'auth.webauthn_failed' })
    })

    it('finish updates the counter when verification succeeds', async () => {
      process.env.WEBAUTHN_RP_ID = 'app.example'
      process.env.WEBAUTHN_ORIGIN = 'https://app.example'
      setQuery(async (sql: unknown) => {
        const s = String(sql)
        if (s.includes('DELETE FROM facility_webauthn_challenges')) return { rows: [], rowCount: 1 }
        if (s.includes('SELECT credential_id, public_key')) {
          return {
            rows: [
              {
                credential_id: 'cred-1',
                public_key: Buffer.from([1, 2, 3]),
                counter: '0',
                transports: ['internal'],
              },
            ],
            rowCount: 1,
          }
        }
        return { rows: [], rowCount: 1 }
      })
      vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({
        verified: true,
        authenticationInfo: { newCounter: 1 },
      } as never)

      await expect(
        finishWebAuthnAuthentication(pool, {
          siteId: 's',
          userId: 'u',
          challenge: 'auth-challenge',
          response: { id: 'cred-1' } as never,
        }),
      ).resolves.toEqual({ ok: true })
    })
  })

  describe('list / delete / has', () => {
    it('lists mapped credentials', async () => {
      const created = new Date('2026-10-10T12:00:00.000Z')
      setQuery(async () => ({
        rows: [
          {
            credential_id: 'cred-1',
            backed_up: true,
            created_at: created,
            last_used_at: null,
          },
        ],
        rowCount: 1,
      }))
      await expect(listWebAuthnCredentials(pool, { siteId: 's', userId: 'u' })).resolves.toEqual([
        {
          credentialId: 'cred-1',
          backedUp: true,
          createdAt: created.toISOString(),
          lastUsedAt: null,
        },
      ])
    })

    it('delete reports whether a row was removed', async () => {
      setQuery(async () => ({ rows: [], rowCount: 1 }))
      await expect(
        deleteWebAuthnCredential(pool, { siteId: 's', userId: 'u', credentialId: 'cred-1' }),
      ).resolves.toBe(true)
      setQuery(async () => ({ rows: [], rowCount: 0 }))
      await expect(
        deleteWebAuthnCredential(pool, { siteId: 's', userId: 'u', credentialId: 'missing' }),
      ).resolves.toBe(false)
    })

    it('userHasWebAuthn is true only when a credential exists', async () => {
      setQuery(async () => ({ rows: [{ n: '0' }], rowCount: 1 }))
      await expect(userHasWebAuthn(pool, 's', 'u')).resolves.toBe(false)
      setQuery(async () => ({ rows: [{ n: '2' }], rowCount: 1 }))
      await expect(userHasWebAuthn(pool, 's', 'u')).resolves.toBe(true)
    })
  })
})
