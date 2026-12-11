import { describe, expect, it } from 'vitest'
import {
  changedVaultEntries,
  mayChangeVaultEntries,
  mergeVaultChanges,
  parseFacilityKeyVault,
  type FacilityKeyVault,
  type VaultKeyWrap,
} from './keyVault.js'

function wrap(tag: string): VaultKeyWrap {
  return {
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: `salt${tag}AAAAAAAAAAAA==` },
    iv: `iv${tag}AAAAAAAAAAAA`,
    wrapped: `wrapped${tag}AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`,
  }
}

const ADMIN = '00000000-0000-4000-8000-0000000000a1'
const NURSE = '00000000-0000-4000-8000-0000000000b2'
const MIDWIFE = '00000000-0000-4000-8000-0000000000c3'

const vault: FacilityKeyVault = {
  keyId: '6f1c2d3e-0000-4000-8000-000000000001',
  perUser: { [ADMIN]: wrap('a'), [NURSE]: wrap('n') },
  recovery: wrap('r'),
}

describe('parseFacilityKeyVault', () => {
  it('reads a vault a workstation wrote', () => {
    expect(parseFacilityKeyVault(JSON.parse(JSON.stringify(vault)))).toEqual(vault)
  })

  it('refuses a vault without a key id, without members, or with a stray field', () => {
    const { keyId: _keyId, ...noKeyId } = vault
    expect(parseFacilityKeyVault(noKeyId)).toBeNull()
    expect(parseFacilityKeyVault({ ...vault, perUser: {} })).toBeNull()
    expect(parseFacilityKeyVault({ ...vault, dek: 'plaintext' })).toBeNull()
  })

  it('refuses a wrap that is not one: another derivation, a missing field, a field too many', () => {
    const md5 = { ...wrap('x'), kdf: { ...wrap('x').kdf, hash: 'MD5' } }
    expect(parseFacilityKeyVault({ ...vault, perUser: { [ADMIN]: md5 } })).toBeNull()
    const { iv: _iv, ...noIv } = wrap('x')
    expect(parseFacilityKeyVault({ ...vault, perUser: { [ADMIN]: noIv } })).toBeNull()
    expect(
      parseFacilityKeyVault({ ...vault, perUser: { [ADMIN]: { ...wrap('x'), key: 'k' } } }),
    ).toBeNull()
  })
})

describe('changedVaultEntries', () => {
  it('names the member whose wrap moved, the one removed and the recovery wrap', () => {
    const after: FacilityKeyVault = {
      keyId: vault.keyId,
      perUser: { [ADMIN]: wrap('a2'), [MIDWIFE]: wrap('m') },
      recovery: wrap('r2'),
    }
    expect(changedVaultEntries(vault, after)).toEqual([ADMIN, NURSE, MIDWIFE, 'recovery'].sort())
  })

  it('names nothing when nothing moved, and everything when the key itself is another', () => {
    expect(changedVaultEntries(vault, { ...vault })).toEqual([])
    expect(changedVaultEntries(vault, { ...vault, keyId: 'another-key-0000' })).toBeNull()
  })

  it('names every entry of a vault created from nothing', () => {
    expect(changedVaultEntries(null, vault)).toEqual([ADMIN, NURSE, 'recovery'].sort())
  })
})

describe('mayChangeVaultEntries', () => {
  it('lets anyone rewrap the key under their own password', () => {
    expect(mayChangeVaultEntries([NURSE], NURSE, false)).toBe(true)
  })

  it('keeps a member from touching a colleague’s wrap, the recovery wrap or the key', () => {
    expect(mayChangeVaultEntries([ADMIN], NURSE, false)).toBe(false)
    expect(mayChangeVaultEntries(['recovery'], NURSE, false)).toBe(false)
    expect(mayChangeVaultEntries(null, NURSE, false)).toBe(false)
  })

  it('lets whoever manages accounts change any entry', () => {
    expect(mayChangeVaultEntries([NURSE, 'recovery'], ADMIN, true)).toBe(true)
    expect(mayChangeVaultEntries(null, ADMIN, true)).toBe(true)
  })
})

describe('mergeVaultChanges', () => {
  it('keeps the server’s wraps and lays this workstation’s changed entries over them', () => {
    const server: FacilityKeyVault = { ...vault, perUser: { ...vault.perUser, [MIDWIFE]: wrap('m') } }
    const local: FacilityKeyVault = { keyId: vault.keyId, perUser: { [ADMIN]: wrap('a2') } }
    expect(mergeVaultChanges(server, local, [ADMIN, NURSE])).toEqual({
      keyId: vault.keyId,
      perUser: { [ADMIN]: wrap('a2'), [MIDWIFE]: wrap('m') },
      recovery: wrap('r'),
    })
  })

  it('carries a removed recovery wrap', () => {
    const local: FacilityKeyVault = { keyId: vault.keyId, perUser: vault.perUser }
    expect(mergeVaultChanges(vault, local, ['recovery'])).not.toHaveProperty('recovery')
  })
})
