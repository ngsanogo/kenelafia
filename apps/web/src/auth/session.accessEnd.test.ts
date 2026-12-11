// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from './enrollment'
import { authenticate, login, unlockSessionWithPassword } from './session'
import { rememberDeactivated } from './deactivation'
import { facilityToday } from './accessEnd'
import { addUser } from './userManagement'

let counter = 0
let dbName: string
let rt: AppRuntime

const ADMIN_PASSWORD = 'SecurePass2024!'
const INTERN_PASSWORD = 'InternPass24!'

beforeEach(async () => {
  dbName = `test-session-access-end-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  localStorage.clear()
  rt.db.close()
  await Dexie.delete(dbName)
})

async function enrollWithIntern() {
  const { site, user: adminUser } = await enroll(rt, {
    siteName: 'CSCOM',
    codePrefix: 'CSK',
    userName: 'Admin',
    username: `admin-${counter}`,
    role: 'ItAdmin',
    password: ADMIN_PASSWORD,
  })
  const admin = (await login(rt, site, adminUser.username, ADMIN_PASSWORD))!
  const created = await addUser(rt, admin, ADMIN_PASSWORD, {
    name: 'Interne',
    username: `interne-${counter}`,
    role: 'Physician',
    password: INTERN_PASSWORD,
  })
  if (!created.ok) throw new Error('setup')
  return { site, admin, intern: created.user }
}

describe('local doors refuse an account past its last day (ADR 0001)', () => {
  it('authenticate and login refuse once the last day has passed', async () => {
    const { site, intern } = await enrollWithIntern()
    await rt.db.users.update(intern.id, { accessEndsOn: '2020-01-01' })

    expect(await authenticate(rt, site, intern.username, INTERN_PASSWORD)).toBeNull()
    expect(await login(rt, site, intern.username, INTERN_PASSWORD)).toBeNull()
  })

  it('unlock refuses with access-ended after the last day, not as a wrong password', async () => {
    const { site, intern } = await enrollWithIntern()
    const session = (await login(rt, site, intern.username, INTERN_PASSWORD))!
    await rt.db.users.update(intern.id, { accessEndsOn: '2020-01-01' })
    const ended = (await rt.repos.users.get(intern.id))!
    const locked = { ...session, user: ended }

    const outcome = await unlockSessionWithPassword(rt, locked, INTERN_PASSWORD)
    expect(outcome).toEqual({ ok: false, reason: 'access-ended' })
  })

  it('unlock refuses with deactivated when this workstation already heard the cut', async () => {
    const { site, intern } = await enrollWithIntern()
    const session = (await login(rt, site, intern.username, INTERN_PASSWORD))!
    rememberDeactivated(site.siteId, intern.id)

    const outcome = await unlockSessionWithPassword(rt, session, INTERN_PASSWORD)
    expect(outcome).toEqual({ ok: false, reason: 'deactivated' })
  })

  it('unlock still opens on the last day itself', async () => {
    const { site, intern } = await enrollWithIntern()
    const session = (await login(rt, site, intern.username, INTERN_PASSWORD))!
    await rt.db.users.update(intern.id, { accessEndsOn: facilityToday(site) })
    const onLastDay = (await rt.repos.users.get(intern.id))!
    const locked = { ...session, user: onLastDay }

    const outcome = await unlockSessionWithPassword(rt, locked, INTERN_PASSWORD)
    expect(outcome.ok).toBe(true)
  })
})
