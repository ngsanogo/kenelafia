import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, loadVault, type AppRuntime } from '@/app/runtime'
import { openRecord, sealRecord, unlockDekBytes } from '@/core/keyvault'
import { enroll } from './enrollment'
import { login } from './session'
import { getLockout, recordFailure } from './lockout'
import { recoverWithKeyAuth, regenerateRecoveryKey } from './vault'
import { nowMillis } from '@/core/clock'

let counter = 0
let dbName: string
let rt: AppRuntime

beforeEach(async () => {
  dbName = `test-vault-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

const input = {
  siteName: 'CSCOM Test',
  codePrefix: 'CSK',
  userName: 'Dr. Awa Traoré',
  username: 'dtraore',
  role: 'Physician' as const,
  password: 'SecurePass2024!',
  recoveryKeyEnabled: true as const,
}
const NEW_PASSWORD = 'OtherPass24'
const RESET_PASSWORD = 'ResetPass99'

/** The session the login screen opens after a recovery, or null when the key was refused. */
async function recoverWithKey(...args: Parameters<typeof recoverWithKeyAuth>) {
  return (await recoverWithKeyAuth(...args))?.session ?? null
}

describe('recoverWithKey — regaining access with a recovery key (forgotten password)', () => {
  it('resets the password, preserves the DEK and signs the user in', async () => {
    const { site, user, recoveryKey } = await enroll(rt, input)
    // Data sealed with the original DEK (via login) must stay readable after recovery.
    const before = await login(rt, site, user.username, input.password)
    const blob = await sealRecord(before!.dek!, 'Patient', 'p1', { family: 'Traoré' })

    const session = await recoverWithKey(rt, site, user.id, recoveryKey!, NEW_PASSWORD)
    expect(session?.dek).toBeDefined()
    expect(await openRecord(session!.dek!, 'Patient', 'p1', blob)).toEqual({ family: 'Traoré' })

    // The old password no longer works, the new one does.
    expect(await login(rt, site, user.username, input.password)).toBeNull()
    const relog = await login(rt, site, user.username, NEW_PASSWORD)
    expect(relog?.dek).toBeDefined()
    // Same DEK after the reset → data sealed beforehand stays readable.
    expect(await openRecord(relog!.dek!, 'Patient', 'p1', blob)).toEqual({ family: 'Traoré' })
  })

  it('rejects an invalid recovery key and leaves the password unchanged', async () => {
    const { site, user } = await enroll(rt, input)
    expect(await recoverWithKey(rt, site, user.id, 'MAUVAISE-CLE-0000', NEW_PASSWORD)).toBeNull()
    // The original password still works (no reset took place).
    expect(await login(rt, site, user.username, input.password)).not.toBeNull()
  })

  it('REFUSES the password in the recovery field (no brute-force oracle)', async () => {
    const { site, user } = await enroll(rt, input)
    // The correct password entered as a "recovery key" must not unlock (recovery envelope only).
    expect(await recoverWithKey(rt, site, user.id, input.password, NEW_PASSWORD)).toBeNull()
    // The original password still works through the normal login (which can lock out).
    expect(await login(rt, site, user.username, input.password)).not.toBeNull()
  })

  it('preserves the recovery key: it still works after a recovery', async () => {
    const { site, user, recoveryKey } = await enroll(rt, input)
    expect(await recoverWithKey(rt, site, user.id, recoveryKey!, NEW_PASSWORD)).not.toBeNull()
    // Recovery only touches the password envelope: the same recovery key stays valid.
    const again = await recoverWithKey(rt, site, user.id, recoveryKey!, RESET_PASSWORD)
    expect(again?.dek).toBeDefined()
    expect(await login(rt, site, user.username, RESET_PASSWORD)).not.toBeNull()
  })

  it('clears the brute-force lockout on a successful recovery', async () => {
    const { site, user, recoveryKey } = await enroll(rt, input)
    for (let i = 0; i < 6; i++) await recordFailure(rt.db, user.id, nowMillis())
    expect((await getLockout(rt.db, user.id))?.failed).toBeGreaterThan(0)

    const session = await recoverWithKey(rt, site, user.id, recoveryKey!, NEW_PASSWORD)
    expect(session).not.toBeNull()
    expect((await getLockout(rt.db, user.id))?.failed ?? 0).toBe(0)
  })
})

describe('regenerateRecoveryKey — rotating the recovery key', () => {
  it('issues a new key, invalidates the old one and keeps the same DEK', async () => {
    const { user, recoveryKey } = await enroll(rt, input)
    const dekBefore = await unlockDekBytes((await loadVault(rt.db))!.data, user.id, input.password)

    const newKey = await regenerateRecoveryKey(rt, user.id, input.password)
    expect(newKey).toBeTruthy()
    expect(newKey).not.toBe(recoveryKey)

    const vault = (await loadVault(rt.db))!.data
    // The old key no longer unlocks; the new one does; the password still does; same DEK throughout.
    expect(await unlockDekBytes(vault, user.id, recoveryKey!)).toBeNull()
    expect(await unlockDekBytes(vault, user.id, newKey!)).toEqual(dekBefore)
    expect(await unlockDekBytes(vault, user.id, input.password)).toEqual(dekBefore)
  })

  it('rejects a wrong password and leaves the recovery key intact', async () => {
    const { user, recoveryKey } = await enroll(rt, input)
    expect(await regenerateRecoveryKey(rt, user.id, 'WrongPass99')).toBeNull()
    // The old recovery key still works.
    const vault = (await loadVault(rt.db))!.data
    expect(await unlockDekBytes(vault, user.id, recoveryKey!)).not.toBeNull()
  })
})
