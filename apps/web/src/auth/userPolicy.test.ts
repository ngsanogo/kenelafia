import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from './enrollment'
import { login, type Session } from './session'
import {
  upsertUserPolicy,
  loadUserPolicy,
  clearUserPolicy,
  canPolicy,
  activeUserPolicyIds,
} from './userPolicy'
import { addUser } from './userManagement'
import { ForbiddenError } from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { listAccessLog, listUserPolicyHistory } from '@/repo/accessLog'

let counter = 0
let dbName: string
let rt: AppRuntime

const ADMIN_PASSWORD = 'SecurePass2024!'
const OTHER_PASSWORD = 'OtherPass24'

beforeEach(async () => {
  dbName = `test-userpolicy-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

async function enrollSite(): Promise<{ site: SiteSingleton; admin: Session }> {
  const { site, user } = await enroll(rt, {
    siteName: 'CSCOM',
    codePrefix: 'CSK',
    userName: 'Admin',
    username: 'admin',
    role: 'ItAdmin',
    password: ADMIN_PASSWORD,
  })
  return { site, admin: (await login(rt, site, user.username, ADMIN_PASSWORD))! }
}

async function adminSession(): Promise<Session> {
  return (await enrollSite()).admin
}

describe('UserPolicy upsert/clear', () => {
  it('grants billing:manage to a Nurse via policy', async () => {
    const admin = await adminSession()
    const added = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Nurse Test',
      username: 'infirmier',
      role: 'Nurse',
      password: OTHER_PASSWORD,
    })
    expect(added.ok).toBe(true)
    if (!added.ok) return

    await upsertUserPolicy(rt, admin, {
      userId: added.user.id,
      grant: ['billing:manage'],
      revoke: [],
      reason: 'Remplacement caisse congé',
    })

    const stored = await loadUserPolicy(rt, added.user.id)
    expect(stored?.grant).toContain('billing:manage')
    expect(canPolicy('Nurse', stored, 'billing:manage')).toBe(true)
    expect(canPolicy('Nurse', stored, 'user:manage')).toBe(false)

    const audit = await listAccessLog(rt.db)
    const row = audit.find((e) => e.action === 'policy-change')
    expect(row?.targetId).toBe(added.user.id)
    expect(row?.targetLabel).toBe('Nurse Test')
    expect(row?.reason).toContain('Remplacement caisse congé')

    const history = await listUserPolicyHistory(rt.db, added.user.id)
    expect(history).toHaveLength(1)
    expect(history[0].reason).toContain('Remplacement caisse congé')
  })

  it('clearUserPolicy removes overrides', async () => {
    const admin = await adminSession()
    const added = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Cashier Temp',
      username: 'caissier',
      role: 'Cashier',
      password: OTHER_PASSWORD,
    })
    if (!added.ok) return

    await upsertUserPolicy(rt, admin, {
      userId: added.user.id,
      grant: ['prescription:write'],
      revoke: [],
      reason: 'test',
    })
    await clearUserPolicy(rt, admin, added.user.id, 'Fin de mission')
    expect(await loadUserPolicy(rt, added.user.id)).toBeNull()

    const cleared = (await listAccessLog(rt.db)).find(
      (e) => e.action === 'policy-change' && e.targetId === added.user.id,
    )
    expect(cleared?.reason).toMatch(/supprimées/i)
  })

  it('upsert with empty grant/revoke clears policy', async () => {
    const admin = await adminSession()
    const added = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'User',
      username: 'infirmier',
      role: 'Nurse',
      password: OTHER_PASSWORD,
    })
    if (!added.ok) return

    await upsertUserPolicy(rt, admin, {
      userId: added.user.id,
      grant: ['billing:manage'],
      revoke: [],
      reason: 'test',
    })
    await upsertUserPolicy(rt, admin, {
      userId: added.user.id,
      grant: [],
      revoke: [],
    })
    expect(await loadUserPolicy(rt, added.user.id)).toBeNull()
  })

  it('activeUserPolicyIds lists users with non-empty overrides', async () => {
    const admin = await adminSession()
    const added = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Badge Test',
      username: 'badge',
      role: 'Nurse',
      password: OTHER_PASSWORD,
    })
    if (!added.ok) return
    expect(await activeUserPolicyIds(rt)).toEqual(new Set())

    await upsertUserPolicy(rt, admin, {
      userId: added.user.id,
      grant: ['billing:manage'],
      revoke: [],
      reason: 'test',
    })
    expect(await activeUserPolicyIds(rt)).toEqual(new Set([added.user.id]))
  })
})

/**
 * RBAC guard on `upsertUserPolicy`/`clearUserPolicy`: every test above drives them through an
 * already-authorised administrator, so deleting the guard would still leave the suite green. A
 * guard is only tested by its refusals.
 */
describe('UserPolicy — who is allowed to change permissions', () => {
  async function physicianSession(): Promise<Session> {
    const { site, admin } = await enrollSite()
    const added = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Soignant',
      username: 'soignant1',
      role: 'Physician',
      password: OTHER_PASSWORD,
    })
    if (!added.ok) throw new Error('setup')
    return (await login(rt, site, 'soignant1', OTHER_PASSWORD))!
  }

  it('refuses to let a physician grant a permission to themselves', async () => {
    const physician = await physicianSession()
    await expect(
      upsertUserPolicy(rt, physician, {
        userId: physician.user.id,
        grant: ['admin:access'],
        revoke: [],
        reason: 'escalade',
      }),
    ).rejects.toThrow(ForbiddenError)
    // …and nothing was written.
    expect(await loadUserPolicy(rt, physician.user.id)).toBeNull()
  })

  it('refuses to let a physician clear someone else’s policy', async () => {
    const physician = await physicianSession()
    await expect(clearUserPolicy(rt, physician, physician.user.id, 'tentative')).rejects.toThrow(
      ForbiddenError,
    )
  })
})
