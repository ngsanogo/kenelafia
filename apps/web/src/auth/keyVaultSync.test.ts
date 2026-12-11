import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  changedVaultEntries,
  mayChangeVaultEntries,
  parseFacilityKeyVault,
  type FacilityKeyVault,
  type FacilityKeyVaultPutRequest,
  type FacilityKeyVaultResponse,
} from '@kenelafia/api-contract'
import { SINGLETON, type VaultSingleton } from '@kenelafia/domain/identity'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { unwrapDekBytes, wrapDek } from '@/core/keyvault'
import { FacilityHttpError, getFacilityKeyVault, putFacilityKeyVault } from '@/api/facility'
import {
  ensureUserVaultWrap,
  KeyVaultError,
  publishKeyVault,
  publishPendingKeyVault,
  resolveFacilityVault,
  writeLocalVault,
} from './keyVaultSync'

vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/facility')>()),
  getFacilityKeyVault: vi.fn(),
  putFacilityKeyVault: vi.fn(),
}))

const SITE = 'site-vault'
const ADMIN = '00000000-0000-4000-8000-0000000000a1'
const NURSE = '00000000-0000-4000-8000-0000000000b2'
const MIDWIFE = '00000000-0000-4000-8000-0000000000c3'

/** In-memory server: same version CAS and vault-entry auth as production. */
function fakeServer(callerOf: () => { userId: string; managesAccounts: boolean }) {
  let stored: FacilityKeyVaultResponse | null = null
  vi.mocked(getFacilityKeyVault).mockImplementation(async () =>
    stored ? structuredClone(stored) : null,
  )
  vi.mocked(putFacilityKeyVault).mockImplementation(async (_site, body: FacilityKeyVaultPutRequest) => {
    const vault = parseFacilityKeyVault(structuredClone(body.vault))
    if (!vault) throw new FacilityHttpError(400, 'validation.failed')
    if ((stored?.version ?? 0) !== body.baseVersion)
      throw new FacilityHttpError(409, 'keyvault.conflict')
    const caller = callerOf()
    const changed = changedVaultEntries(stored?.vault ?? null, vault)
    if (!mayChangeVaultEntries(changed, caller.userId, caller.managesAccounts)) {
      throw new FacilityHttpError(403, 'keyvault.forbidden')
    }
    stored = { vault, version: body.baseVersion + 1 }
    return structuredClone(stored)
  })
  return {
    current: () => stored,
    /** Another workstation published meanwhile. */
    overwrite: (vault: FacilityKeyVault) => {
      stored = { vault, version: (stored?.version ?? 0) + 1 }
    },
  }
}

async function localVault(db: KenelafiaDB): Promise<VaultSingleton | undefined> {
  return (await db.singletons.get(SINGLETON.vault)) as VaultSingleton | undefined
}

async function dekOf(db: KenelafiaDB, userId: string, password: string): Promise<Uint8Array | null> {
  const vault = await localVault(db)
  const wrap = vault?.data.perUser[userId]
  return wrap ? unwrapDekBytes(wrap, password) : null
}

describe('the facility key travels between workstations through the server', () => {
  let workstationA: KenelafiaDB
  let workstationB: KenelafiaDB
  let caller = { userId: ADMIN, managesAccounts: true }

  beforeEach(() => {
    workstationA = openDb(`vault-a-${crypto.randomUUID()}`)
    workstationB = openDb(`vault-b-${crypto.randomUUID()}`)
    caller = { userId: ADMIN, managesAccounts: true }
  })

  afterEach(async () => {
    workstationA.close()
    workstationB.close()
    vi.resetAllMocks()
  })

  it('creates the key on the first workstation and hands the same key to the second', async () => {
    const server = fakeServer(() => caller)
    const first = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', { recoveryEnabled: true })
    await workstationA.singletons.add(first.singleton)
    expect(first.recoveryKey).toMatch(/\S/)
    expect(server.current()?.version).toBe(1)

    const second = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', { recoveryEnabled: true })
    await workstationB.singletons.add(second.singleton)
    expect(second.recoveryKey).toBeUndefined()
    expect(await dekOf(workstationB, ADMIN, 'admin-password-1')).toEqual(
      await dekOf(workstationA, ADMIN, 'admin-password-1'),
    )
  })

  it('adopts the facility’s key when two first sign-ins race, instead of keeping its own', async () => {
    const server = fakeServer(() => caller)
    const winner = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', {
      recoveryEnabled: false,
    })
    await workstationA.singletons.add(winner.singleton)
    vi.mocked(getFacilityKeyVault).mockResolvedValueOnce(null)
    const loser = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', { recoveryEnabled: false })
    expect(loser.singleton.data.keyId).toBe(server.current()?.vault.keyId)
    expect(await unwrapDekBytes(loser.singleton.data.perUser[ADMIN], 'admin-password-1')).toEqual(
      await dekOf(workstationA, ADMIN, 'admin-password-1'),
    )
  })

  it('carries a member added on one workstation to another, which opens the key with their password', async () => {
    fakeServer(() => caller)
    const first = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', { recoveryEnabled: false })
    await workstationA.singletons.add(first.singleton)
    const dek = (await dekOf(workstationA, ADMIN, 'admin-password-1'))!

    await writeLocalVault(
      workstationA,
      {
        ...first.singleton.data,
        perUser: { ...first.singleton.data.perUser, [NURSE]: await wrapDek(dek, 'nurse-pass-2') },
      },
      [NURSE],
    )
    await publishPendingKeyVault(workstationA, SITE)
    expect((await localVault(workstationA))?.dirty).toEqual([])

    caller = { userId: NURSE, managesAccounts: false }
    const resolved = await resolveFacilityVault(SITE, NURSE, 'nurse-pass-2', { recoveryEnabled: false })
    await workstationB.singletons.add(resolved.singleton)
    expect(await dekOf(workstationB, NURSE, 'nurse-pass-2')).toEqual(dek)
  })

  it('keeps both changes when two workstations change different members at the same time', async () => {
    const server = fakeServer(() => caller)
    const first = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', { recoveryEnabled: false })
    await workstationA.singletons.add(first.singleton)
    const dek = (await dekOf(workstationA, ADMIN, 'admin-password-1'))!
    const base = first.singleton.data

    server.overwrite({
      keyId: base.keyId!,
      perUser: { ...base.perUser, [MIDWIFE]: await wrapDek(dek, 'midwife-3') },
    })
    await writeLocalVault(
      workstationA,
      { ...base, perUser: { ...base.perUser, [NURSE]: await wrapDek(dek, 'nurse-pass-2') } },
      [NURSE],
    )

    expect(await publishKeyVault(workstationA, SITE)).toBe('published')
    expect(Object.keys(server.current()!.vault.perUser).sort()).toEqual([ADMIN, NURSE, MIDWIFE].sort())
    expect(Object.keys((await localVault(workstationA))!.data.perUser).sort()).toEqual(
      [ADMIN, NURSE, MIDWIFE].sort(),
    )
  })

  it('refuses a member whose wrap the facility has not shared yet', async () => {
    fakeServer(() => caller)
    const first = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', { recoveryEnabled: false })
    await workstationA.singletons.add(first.singleton)
    await expect(
      resolveFacilityVault(SITE, NURSE, 'nurse-pass-2', { recoveryEnabled: false }),
    ).rejects.toEqual(new KeyVaultError('key_not_shared'))
  })

  it('refuses to merge a workstation that holds another key than the facility’s', async () => {
    const server = fakeServer(() => caller)
    const facility = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', {
      recoveryEnabled: false,
    })
    await workstationA.singletons.add(facility.singleton)
    const ownKey = crypto.getRandomValues(new Uint8Array(32))
    await workstationB.singletons.add({
      key: SINGLETON.vault,
      data: {
        keyId: crypto.randomUUID(),
        perUser: { [ADMIN]: await wrapDek(ownKey, 'admin-password-1') },
      },
      dirty: ['*'],
    })
    await expect(publishKeyVault(workstationB, SITE)).rejects.toEqual(new KeyVaultError('key_mismatch'))
    expect(server.current()?.vault.keyId).toBe(facility.singleton.data.keyId)
  })
})

describe('ensureUserVaultWrap', () => {
  let db: KenelafiaDB

  beforeEach(() => {
    db = openDb(`vault-wrap-${crypto.randomUUID()}`)
    fakeServer(() => ({ userId: ADMIN, managesAccounts: true }))
  })

  afterEach(() => {
    db.close()
    vi.resetAllMocks()
  })

  it('mints a wrap for a member when a twin already holds one under the same password', async () => {
    const ghost = '11111111-1111-4111-8111-111111111111'
    const real = '22222222-2222-4222-8222-222222222222'
    const password = 'SharedPass-2024!'
    const first = await resolveFacilityVault(SITE, ghost, password, { recoveryEnabled: false })
    await db.singletons.add(first.singleton)
    expect(await dekOf(db, real, password)).toBeNull()

    expect(await ensureUserVaultWrap(db, real, password)).toBe(true)
    const dekGhost = await dekOf(db, ghost, password)
    const dekReal = await dekOf(db, real, password)
    expect(dekReal).not.toBeNull()
    expect(dekReal).toEqual(dekGhost)
    const vault = await localVault(db)
    expect(vault?.dirty).toContain(real)
  })

  it('returns false when no existing wrap opens with that password', async () => {
    const first = await resolveFacilityVault(SITE, ADMIN, 'admin-password-1', { recoveryEnabled: false })
    await db.singletons.add(first.singleton)
    expect(await ensureUserVaultWrap(db, NURSE, 'wrong-password')).toBe(false)
    expect(await dekOf(db, NURSE, 'wrong-password')).toBeNull()
  })
})
