import { describe, expect, it } from 'vitest'
import {
  canonicalUsernameOwnerId,
  pickUsernameMatch,
  reconcileUsernames,
  resolvedUsernameForUser,
} from './usernameCollision'
import { disambiguateUsername } from '@kenelafia/api-contract'
import type { User } from '@kenelafia/domain/entities'

describe('username collision — deterministic uniqueness', () => {
  const u1 = { id: 'bbbb-0000-0000-0000-000000000001', username: 'atraore' }
  const u2 = { id: 'aaaa-0000-0000-0000-000000000002', username: 'atraore' }

  it('without a password, the canonical owner is the lexicographically smallest id', () => {
    expect(canonicalUsernameOwnerId([u1, u2])).toBe(u2.id)
  })

  it('a row that holds a local password keeps the login over a passwordless twin', () => {
    // Smaller id, no password — the pull duplicate that would otherwise win Array.find and
    // block sign-in.
    const ghost = { id: '1111-0000-0000-0000-000000000001', username: 'secretaire' } as User
    const real = {
      id: '9999-0000-0000-0000-000000000002',
      username: 'secretaire',
      passwordHash: { kdf: 'argon2id' },
    } as User
    expect(canonicalUsernameOwnerId([ghost, real])).toBe(real.id)
    expect(pickUsernameMatch([ghost, real])?.id).toBe(real.id)
  })

  it('disambiguateUsername: suffix derived from the id', () => {
    expect(disambiguateUsername('atraore', u1.id)).toBe('atraore-bbbb')
  })

  it('resolvedUsernameForUser: the winner keeps the base name, the other gets suffixed', () => {
    expect(resolvedUsernameForUser(u2, [u1, u2])).toBe('atraore')
    expect(resolvedUsernameForUser(u1, [u1, u2])).toBe('atraore-bbbb')
  })

  it('reconcileUsernames renames the non-owner', async () => {
    const updates: { id: string; username: string }[] = []
    const db = {
      users: {
        where: () => ({
          equals: () => ({
            toArray: () =>
              Promise.resolve([
                { id: u1.id, username: 'atraore', del: 0 },
                { id: u2.id, username: 'atraore', del: 0 },
              ]),
          }),
        }),
        update: (id: string, patch: { username: string }) => {
          updates.push({ id, username: patch.username })
          return Promise.resolve()
        },
      },
    }
    const renames = await reconcileUsernames(db as never)
    expect(renames).toHaveLength(1)
    expect(renames[0]).toMatchObject({ userId: u1.id, from: 'atraore', to: 'atraore-bbbb' })
  })

  it('reconcileUsernames renames the passwordless duplicate, not the unlockable account', async () => {
    const updates: { id: string; username: string }[] = []
    const ghostId = '1111-0000-0000-0000-000000000001'
    const realId = '9999-0000-0000-0000-000000000002'
    const db = {
      users: {
        where: () => ({
          equals: () => ({
            toArray: () =>
              Promise.resolve([
                { id: ghostId, username: 'secretaire', del: 0 },
                {
                  id: realId,
                  username: 'secretaire',
                  del: 0,
                  passwordHash: { kdf: 'argon2id' },
                },
              ]),
          }),
        }),
        update: (id: string, patch: { username: string }) => {
          updates.push({ id, username: patch.username })
          return Promise.resolve()
        },
      },
    }
    const renames = await reconcileUsernames(db as never)
    expect(renames).toHaveLength(1)
    expect(renames[0]).toMatchObject({
      userId: ghostId,
      from: 'secretaire',
      to: disambiguateUsername('secretaire', ghostId),
    })
  })
})
