// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { DEFAULT_SITE_SECURITY } from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { SINGLETON } from '@kenelafia/domain/identity'
import type { User } from '@kenelafia/domain/entities'
import { enroll } from './enrollment'
import { authenticate, authenticateByUserId, login, unlockSessionWithPassword } from './session'
import { addUser, deactivateUser } from './userManagement'

let counter = 0
let dbName: string
let rt: AppRuntime

const ADMIN_PASSWORD = 'SecurePass2024!'
const MEMBER_PASSWORD = 'MemberPass24!'
const DELAY = 30

beforeEach(async () => {
  dbName = `test-session-idle-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  localStorage.clear()
  rt.db.close()
  await Dexie.delete(dbName)
})

/** A facility whose idle rule is on, its administrator and one physician. */
async function enrollWithMember() {
  const enrolled = await enroll(rt, {
    siteName: 'CSCOM',
    codePrefix: 'CSK',
    userName: 'Admin',
    username: `admin-${counter}`,
    role: 'ItAdmin',
    password: ADMIN_PASSWORD,
  })
  const site: SiteSingleton = {
    ...enrolled.site,
    security: { ...DEFAULT_SITE_SECURITY, inactiveAccountDays: DELAY },
  }
  await rt.db.singletons.put({ ...site, key: SINGLETON.site })
  const admin = (await login(rt, site, enrolled.user.username, ADMIN_PASSWORD))!
  const created = await addUser(rt, admin, ADMIN_PASSWORD, {
    name: 'Dr Diallo',
    username: `diallo-${counter}`,
    role: 'Physician',
    password: MEMBER_PASSWORD,
  })
  if (!created.ok) throw new Error('setup')
  return { site, admin, adminUser: enrolled.user, member: created.user }
}

async function lastUsedHere(userId: string, daysAgo: number): Promise<void> {
  await rt.db.users.update(userId, {
    lastSuccessfulLoginAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
  })
}

async function usedWithinTheLastMinute(userId: string): Promise<boolean> {
  const row = (await rt.repos.users.getIncludingDeleted(userId)) as User
  return Date.now() - Date.parse(row.lastSuccessfulLoginAt ?? '') < 60_000
}

describe('local doors refuse an account unused here for too long (ADR 0004)', () => {
  it('a sign-in past the delay is refused, and one short of it opens and counts as use', async () => {
    const { site, member } = await enrollWithMember()
    await lastUsedHere(member.id, DELAY + 1)
    const past = await authenticate(rt, site, member.username, MEMBER_PASSWORD)
    await lastUsedHere(member.id, DELAY - 1)
    const within = await authenticate(rt, site, member.username, MEMBER_PASSWORD)

    expect(past).toBeNull()
    expect(within).not.toBeNull()
    expect(await usedWithinTheLastMinute(member.id)).toBe(true)
  })

  it('opens when the server just admitted the person, who may work on another workstation', async () => {
    const { site, member } = await enrollWithMember()
    await lastUsedHere(member.id, DELAY + 1)

    const auth = await authenticateByUserId(rt, site, member.id, MEMBER_PASSWORD, 'server-admitted')

    expect(auth).not.toBeNull()
  })

  it('never refuses an account manager', async () => {
    const { site, adminUser } = await enrollWithMember()
    await lastUsedHere(adminUser.id, DELAY * 10)

    expect(await authenticate(rt, site, adminUser.username, ADMIN_PASSWORD)).not.toBeNull()
  })

  it('an unlock past the delay is refused as idle, not as a wrong password', async () => {
    const { site, member } = await enrollWithMember()
    const session = (await login(rt, site, member.username, MEMBER_PASSWORD))!
    await lastUsedHere(member.id, DELAY + 1)

    expect(await unlockSessionWithPassword(rt, session, 'wrong')).toEqual({
      ok: false,
      reason: 'bad-password',
    })
    expect(await unlockSessionWithPassword(rt, session, MEMBER_PASSWORD)).toEqual({
      ok: false,
      reason: 'idle',
    })
  })

  it('an unlock counts as use, under a role that may not read account rows', async () => {
    const { site, member } = await enrollWithMember()
    const session = (await login(rt, site, member.username, MEMBER_PASSWORD))!
    await lastUsedHere(member.id, DELAY - 1)
    // The scope the app sets for a signed-in physician: no `admin:users`.
    rt.readGuard.set({ kind: 'session', ctx: session.ctx })

    const outcome = await unlockSessionWithPassword(rt, session, MEMBER_PASSWORD)

    rt.readGuard.set({ kind: 'open', reason: 'test: read the stamp back' })
    expect(outcome.ok).toBe(true)
    expect(await usedWithinTheLastMinute(member.id)).toBe(true)
  })
})

describe('an unlock reads the stored account, not the copy taken at sign-in', () => {
  it('refuses once a last day that has passed reached this workstation', async () => {
    const { site, member } = await enrollWithMember()
    const session = (await login(rt, site, member.username, MEMBER_PASSWORD))!
    await rt.db.users.update(member.id, { accessEndsOn: '2020-01-01' })

    expect(await unlockSessionWithPassword(rt, session, MEMBER_PASSWORD)).toEqual({
      ok: false,
      reason: 'access-ended',
    })
  })

  it('refuses once the account was deactivated on this workstation', async () => {
    const { site, admin, member } = await enrollWithMember()
    const session = (await login(rt, site, member.username, MEMBER_PASSWORD))!
    const deactivated = await deactivateUser(rt, admin, member.id)

    expect(deactivated.ok).toBe(true)
    expect(await unlockSessionWithPassword(rt, session, MEMBER_PASSWORD)).toEqual({
      ok: false,
      reason: 'deactivated',
    })
  })
})
