import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from './enrollment'
import {
  login,
  permissionOverridesEqual,
  permissionOverridesFromPolicy,
  reloadSessionPolicy,
  sessionCan,
  sessionWithinModules,
  type Session,
} from './session'
import { upsertUserPolicy } from './userPolicy'
import { addUser } from './userManagement'

let counter = 0
let dbName: string
let rt: AppRuntime

const ADMIN_PASSWORD = 'SecurePass2024!'
const OTHER_PASSWORD = 'OtherPass24'

beforeEach(async () => {
  dbName = `test-session-policy-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('permissionOverridesEqual', () => {
  it('treats grant order as irrelevant', () => {
    expect(
      permissionOverridesEqual(
        { grant: ['billing:read', 'pharmacy:write'] },
        { grant: ['pharmacy:write', 'billing:read'] },
      ),
    ).toBe(true)
  })

  it('detects revoke changes', () => {
    expect(permissionOverridesEqual({ revoke: ['billing:manage'] }, { revoke: [] })).toBe(false)
  })
})

describe('permissionOverridesFromPolicy', () => {
  it('returns undefined when policy is null', () => {
    expect(permissionOverridesFromPolicy(null)).toBeUndefined()
  })
})

describe('reloadSessionPolicy', () => {
  it('returns changed:false when overrides are unchanged', async () => {
    const { site, user } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Admin',
      username: 'admin',
      role: 'ItAdmin',
      password: ADMIN_PASSWORD,
    })
    const session = (await login(rt, site, user.username, ADMIN_PASSWORD))!
    const result = await reloadSessionPolicy(rt, session)
    expect(result.changed).toBe(false)
    expect(result.session).toBe(session)
  })

  it('returns changed:true after UserPolicy upsert', async () => {
    const { site, user } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Admin',
      username: 'admin2',
      role: 'ItAdmin',
      password: ADMIN_PASSWORD,
    })
    const admin = (await login(rt, site, user.username, ADMIN_PASSWORD))!
    const added = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Cashier Test',
      username: 'caissier-pol',
      role: 'Cashier',
      password: OTHER_PASSWORD,
    })
    expect(added.ok).toBe(true)
    if (!added.ok) return

    const session = (await login(rt, site, added.user.username, OTHER_PASSWORD))!
    expect(session.permissionOverrides).toBeUndefined()

    await upsertUserPolicy(rt, admin, {
      userId: added.user.id,
      grant: ['billing:read'],
      revoke: [],
      reason: 'test',
    })

    const result = await reloadSessionPolicy(rt, session)
    expect(result.changed).toBe(true)
    expect(result.session.permissionOverrides).toEqual({
      grant: ['billing:read'],
      revoke: [],
    })
    expect(result.session.ctx.permissionOverrides).toEqual({
      grant: ['billing:read'],
      revoke: [],
    })
  })
})

describe('sessionWithinModules', () => {
  const physician = {
    user: { role: 'Physician' },
    ctx: { role: 'Physician' },
    permissionOverrides: { grant: ['billing:manage'], revoke: ['patient:merge'] },
  } as unknown as Session

  it('hands back the same session to a consultation practice with every option', () => {
    const practice = {
      moduleFlags: { pharmacy: true, imaging: true, analytics: true, research: true },
    }
    expect(sessionWithinModules(physician, practice)).toBe(physician)
  })

  it('leaves a physician of an agenda-only facility the file and the appointments, and no clinical act', () => {
    const agendaOnly = { moduleEntitlements: 'explicit' as const, moduleFlags: { agenda: true } }

    const session = sessionWithinModules(physician, agendaOnly)

    expect(sessionCan(session, 'patient:write')).toBe(true)
    expect(sessionCan(session, 'appointment:write')).toBe(true)
    expect(sessionCan(session, 'clinical:read')).toBe(false)
    expect(sessionCan(session, 'clinical:write')).toBe(false)
    expect(sessionCan(session, 'prescription:write')).toBe(false)
    // A grant of the person's policy does not reopen a module the facility does not run.
    expect(sessionCan(session, 'billing:manage')).toBe(false)
    // What the policy already revoked stays revoked, and the repositories read the same overrides.
    expect(sessionCan(session, 'patient:merge')).toBe(false)
    expect(session.ctx.permissionOverrides).toBe(session.permissionOverrides)
    expect(sessionCan(physician, 'clinical:write')).toBe(true)
  })
})
