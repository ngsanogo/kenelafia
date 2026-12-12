import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, loadVault, type AppRuntime } from '@/app/runtime'
import { openRecord, sealRecord } from '@/core/keyvault'
import { enroll } from './enrollment'
import { login, type Session } from './session'
import { ForbiddenError, type Role } from '@kenelafia/api-contract'
import {
  addUser,
  resetUserPassword,
  changeUserRole,
  deactivateUser,
  reactivateUser,
  setAccessEnd,
  setProfessionalNumber,
} from './userManagement'

let counter = 0
let dbName: string
let rt: AppRuntime

const ADMIN_PASSWORD = 'SecurePass2024!'
const OTHER_PASSWORD = 'OtherPass24'
const RESET_PASSWORD = 'ResetPass99'
const adminInput = {
  siteName: 'CSCOM Test',
  codePrefix: 'CSK',
  userName: 'Dr Superviseure',
  username: 'dsuperviseure',
  role: 'ItAdmin' as const,
  password: ADMIN_PASSWORD,
}

/** Enrols the facility with an administrator and returns their unlocked session (DEK in memory). */
async function enrollAdmin(): Promise<{
  site: Awaited<ReturnType<typeof enroll>>['site']
  admin: Session
}> {
  const { site, user } = await enroll(rt, adminInput)
  const admin = await login(rt, site, user.username, ADMIN_PASSWORD)
  return { site, admin: admin! }
}

beforeEach(async () => {
  dbName = `test-usermgmt-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('addUser — adding a physician account', () => {
  it('creates the account and its DEK envelope, and the new physician opens the same sealed data', async () => {
    const { site, admin } = await enrollAdmin()
    // Data sealed with the site DEK (through the admin session).
    const blob = await sealRecord(admin.dek!, 'Patient', 'p1', { family: 'Traoré' })

    const res = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Awa Koné',
      username: 'akone',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.user.role).toBe('Physician')

    // The new account signs in with its own password and opens the sealed data → same wrapped DEK.
    const sess = await login(rt, site, res.user.username, OTHER_PASSWORD)
    expect(sess?.dek).toBeDefined()
    expect(await openRecord(sess!.dek!, 'Patient', 'p1', blob)).toEqual({ family: 'Traoré' })

    expect((await rt.repos.users.listActive()).length).toBe(2)
  })

  it('rejects a wrong administrator password and creates no account', async () => {
    const { admin } = await enrollAdmin()
    const res = await addUser(rt, admin, 'WrongPass99', {
      name: 'X',
      username: 'xuser',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    expect(res).toEqual({ ok: false, reason: 'wrong-password' })
    expect((await rt.repos.users.listActive()).length).toBe(1)
  })

  it('refuses a code that is not a role (a forged picker value)', async () => {
    const { admin } = await enrollAdmin()
    const res = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Forged',
      username: 'forged',
      role: 'Superuser' as Role,
      password: OTHER_PASSWORD,
    })
    expect(res).toEqual({ ok: false, reason: 'unknown-role' })
    expect((await rt.repos.users.listActive()).length).toBe(1)
  })

  it('refuses account creation to a physician (not an administrator)', async () => {
    const { site, user } = await enroll(rt, { ...adminInput, role: 'Physician' })
    const physician = await login(rt, site, user.username, ADMIN_PASSWORD)
    await expect(
      addUser(rt, physician!, ADMIN_PASSWORD, {
        name: 'X',
        username: 'xuser2',
        role: 'Physician',
        password: OTHER_PASSWORD,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError)
  })
})

describe('resetUserPassword — an administrator rescues a forgotten password', () => {
  it('resets the target password and preserves the DEK (data still readable)', async () => {
    const { site, admin } = await enrollAdmin()
    const blob = await sealRecord(admin.dek!, 'Patient', 'p2', { family: 'Diallo' })
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'B',
      username: 'buser',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const res = await resetUserPassword(rt, admin, ADMIN_PASSWORD, created.user.id, RESET_PASSWORD)
    expect(res.ok).toBe(true)

    expect(await login(rt, site, created.user.username, OTHER_PASSWORD)).toBeNull() // old password KO
    const sess = await login(rt, site, created.user.username, RESET_PASSWORD) // new password OK
    expect(sess?.dek).toBeDefined()
    expect(await openRecord(sess!.dek!, 'Patient', 'p2', blob)).toEqual({ family: 'Diallo' })
  })

  it('rejects a wrong administrator password', async () => {
    const { admin } = await enrollAdmin()
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'B',
      username: 'buser2',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!created.ok) throw new Error('setup')
    expect(await resetUserPassword(rt, admin, 'WrongPass99', created.user.id, RESET_PASSWORD)).toEqual({
      ok: false,
      reason: 'wrong-password',
    })
  })
})

describe('changeUserRole — promotion / demotion', () => {
  it('promotes a physician to facility administrator', async () => {
    const { admin } = await enrollAdmin()
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'B',
      username: 'buser3',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!created.ok) throw new Error('setup')
    const res = await changeUserRole(rt, admin, created.user.id, 'ItAdmin')
    expect(res.ok && res.user.role).toBe('ItAdmin')
  })

  it('refuses to demote the LAST administrator', async () => {
    const { admin } = await enrollAdmin()
    expect(await changeUserRole(rt, admin, admin.user.id, 'Physician')).toEqual({
      ok: false,
      reason: 'last-administrator',
    })
  })

  /**
   * RBAC guard on `changeUserRole`. Both tests above drive it through an already-authorised
   * administrator, so they would stay green even with the guard deleted — privilege escalation would
   * be reachable with a green board. A guard is only tested by its refusals.
   */
  it('refuses to let a physician change a role (no lateral promotion)', async () => {
    const { site, admin } = await enrollAdmin()
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Soignant',
      username: 'csoignant',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!created.ok) throw new Error('setup')
    const physician = (await login(rt, site, 'csoignant', OTHER_PASSWORD))!

    // The physician tries to promote themselves to administrator.
    await expect(changeUserRole(rt, physician, created.user.id, 'ItAdmin')).rejects.toThrow(
      ForbiddenError,
    )
    // …and the role has not moved in the database.
    expect((await rt.repos.users.get(created.user.id))?.role).toBe('Physician')
  })
})

describe('setAccessEnd — a temporary account', () => {
  async function intern(admin: Session) {
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Interne',
      username: 'interne1',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!created.ok) throw new Error('setup')
    return created.user
  }

  it('sets, moves and clears the last day, the account and its key staying whole', async () => {
    const { admin } = await enrollAdmin()
    const user = await intern(admin)

    expect(await setAccessEnd(rt, admin, user.id, '2026-12-31')).toMatchObject({
      ok: true,
      user: { accessEndsOn: '2026-12-31' },
    })
    await setAccessEnd(rt, admin, user.id, '2027-01-15')
    expect((await rt.repos.users.get(user.id))?.accessEndsOn).toBe('2027-01-15')
    await setAccessEnd(rt, admin, user.id, null)
    expect((await rt.repos.users.get(user.id))?.accessEndsOn).toBeNull()
    // Unlike a deactivation, nothing to undo: still listed, still able to unlock.
    expect((await rt.repos.users.listActive()).map((u) => u.id)).toContain(user.id)
    expect((await loadVault(rt.db))!.data.perUser[user.id]).toBeDefined()
  })

  it("refuses a day that is not a calendar day, and one's own account", async () => {
    const { admin } = await enrollAdmin()
    const user = await intern(admin)
    expect(await setAccessEnd(rt, admin, user.id, '2026-02-30')).toEqual({
      ok: false,
      reason: 'invalid-date',
    })
    expect(await setAccessEnd(rt, admin, admin.user.id, '2026-12-31')).toEqual({
      ok: false,
      reason: 'self',
    })
    expect((await rt.repos.users.get(user.id))?.accessEndsOn).toBeUndefined()
  })

  it('records a professional number, on one’s own account too, and clears it', async () => {
    const { admin } = await enrollAdmin()
    const user = await intern(admin)
    await setProfessionalNumber(rt, admin, user.id, '  M-1234   / 07 ')
    expect((await rt.repos.users.get(user.id))?.professionalNumber).toBe('M-1234 / 07')
    await setProfessionalNumber(rt, admin, user.id, ' ')
    expect((await rt.repos.users.get(user.id))?.professionalNumber).toBeNull()
    await setProfessionalNumber(rt, admin, admin.user.id, 'M-1')
    expect((await rt.repos.users.get(admin.user.id))?.professionalNumber).toBe('M-1')
  })

  it('refuses a physician writing their own professional number', async () => {
    const { site, admin } = await enrollAdmin()
    const user = await intern(admin)
    const self = (await login(rt, site, 'interne1', OTHER_PASSWORD))!
    await expect(setProfessionalNumber(rt, self, user.id, 'M-9')).rejects.toThrow(ForbiddenError)
  })

  it("refuses a physician setting a colleague's last day", async () => {
    const { site, admin } = await enrollAdmin()
    const user = await intern(admin)
    await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Collègue',
      username: 'collegue1',
      role: 'Physician',
      password: RESET_PASSWORD,
    })
    const colleague = (await login(rt, site, 'collegue1', RESET_PASSWORD))!
    await expect(setAccessEnd(rt, colleague, user.id, '2099-12-31')).rejects.toThrow(ForbiddenError)
    expect((await rt.repos.users.get(user.id))?.accessEndsOn).toBeUndefined()
  })
})

describe('deactivateUser — revoking an account', () => {
  it('deactivates an account (out of listActive) and removes its DEK envelope', async () => {
    const { admin } = await enrollAdmin()
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'B',
      username: 'buser4',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!created.ok) throw new Error('setup')

    const res = await deactivateUser(rt, admin, created.user.id)
    expect(res.ok).toBe(true)
    expect((await rt.repos.users.listActive()).map((u) => u.id)).not.toContain(created.user.id)
    expect((await loadVault(rt.db))!.data.perUser[created.user.id]).toBeUndefined()
  })

  it('refuses to deactivate oneself', async () => {
    const { admin } = await enrollAdmin()
    expect(await deactivateUser(rt, admin, admin.user.id)).toEqual({ ok: false, reason: 'self' })
  })
})

describe('reactivateUser — bringing a deactivated account back', () => {
  /** Deactivate a fresh physician and return its id + username for the reactivation tests. */
  async function deactivatedPhysician(admin: Session): Promise<{ id: string; username: string }> {
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Fatou Sow',
      username: 'fsow',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!created.ok) throw new Error('setup')
    const off = await deactivateUser(rt, admin, created.user.id)
    if (!off.ok) throw new Error('setup')
    return { id: created.user.id, username: created.user.username }
  }

  it('clears the tombstone AND re-wraps the site DEK (reactivated user opens the same sealed data)', async () => {
    const { site, admin } = await enrollAdmin()
    // Data sealed with the site DEK before the account is touched.
    const blob = await sealRecord(admin.dek!, 'Patient', 'p9', { family: 'Cissé' })
    const { id, username } = await deactivatedPhysician(admin)

    // The DEK envelope was destroyed on deactivation…
    expect((await loadVault(rt.db))!.data.perUser[id]).toBeUndefined()

    const res = await reactivateUser(rt, admin, ADMIN_PASSWORD, id, RESET_PASSWORD)
    expect(res.ok).toBe(true)

    // Back among the active accounts, tombstone cleared.
    expect((await rt.repos.users.listActive()).map((u) => u.id)).toContain(id)
    // The envelope is back…
    expect((await loadVault(rt.db))!.data.perUser[id]).toBeDefined()

    // The decisive check: signing in with the new password must open data sealed with the
    // original site DEK, not just clear the tombstone without re-wrapping the key.
    expect(await login(rt, site, username, OTHER_PASSWORD)).toBeNull() // old password KO
    const sess = await login(rt, site, username, RESET_PASSWORD)
    expect(sess?.dek).toBeDefined()
    expect(await openRecord(sess!.dek!, 'Patient', 'p9', blob)).toEqual({ family: 'Cissé' })
  })

  it('rejects a wrong administrator password and leaves the account deactivated', async () => {
    const { admin } = await enrollAdmin()
    const { id } = await deactivatedPhysician(admin)
    expect(await reactivateUser(rt, admin, 'WrongPass99', id, RESET_PASSWORD)).toEqual({
      ok: false,
      reason: 'wrong-password',
    })
    expect((await rt.repos.users.listActive()).map((u) => u.id)).not.toContain(id)
  })

  it('refuses reactivation when the freed username was reused by another active account', async () => {
    const { admin } = await enrollAdmin()
    const { id } = await deactivatedPhysician(admin) // username 'fsow' is now free
    // Another account claims the freed username.
    const reuse = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Autre',
      username: 'fsow',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    expect(reuse.ok).toBe(true)
    expect(await reactivateUser(rt, admin, ADMIN_PASSWORD, id, RESET_PASSWORD)).toEqual({
      ok: false,
      reason: 'username-taken',
    })
  })

  it('is a no-op for an already-active account', async () => {
    const { admin } = await enrollAdmin()
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Active',
      username: 'active1',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!created.ok) throw new Error('setup')
    const res = await reactivateUser(rt, admin, ADMIN_PASSWORD, created.user.id, RESET_PASSWORD)
    expect(res.ok).toBe(true)
  })

  it('refuses reactivation to a physician (not an administrator)', async () => {
    const { site, admin } = await enrollAdmin()
    const { id } = await deactivatedPhysician(admin)
    const other = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Soignant',
      username: 'csoignant2',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!other.ok) throw new Error('setup')
    const physician = (await login(rt, site, 'csoignant2', OTHER_PASSWORD))!
    await expect(reactivateUser(rt, physician, OTHER_PASSWORD, id, RESET_PASSWORD)).rejects.toThrow(
      ForbiddenError,
    )
  })
})
