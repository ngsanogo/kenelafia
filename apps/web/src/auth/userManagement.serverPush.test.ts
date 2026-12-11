// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from './enrollment'
import { login } from './session'
import { addUser, resetUserPassword } from './userManagement'
import { FacilityHttpError } from '@/api/facility'

const upsertFacilityUserOnServer = vi.hoisted(() => vi.fn(async () => undefined))
const reprovePersonSession = vi.hoisted(() => vi.fn(async () => true))
const loadSyncTokenMock = vi.hoisted(() => vi.fn((_siteId?: string) => 'device-token'))

vi.mock('@/api/facility', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  upsertFacilityUserOnServer,
}))
vi.mock('@/sync/personSessionRenewal', () => ({ reprovePersonSession }))
vi.mock('@/sync/config', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadSyncToken: (siteId?: string) => loadSyncTokenMock(siteId),
}))

const ADMIN_PASSWORD = 'SecurePass2024!'
let counter = 0
let dbName: string
let rt: AppRuntime

beforeEach(async () => {
  upsertFacilityUserOnServer.mockReset().mockResolvedValue(undefined)
  reprovePersonSession.mockReset().mockResolvedValue(true)
  loadSyncTokenMock.mockReset().mockReturnValue('device-token')
  dbName = `test-usermgmt-push-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('userManagement — server credential push', () => {
  it('re-proves the admin session before pushing a password reset so step-up cannot drop the hash', async () => {
    const { site, user } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Dr Superviseure',
      username: 'dsuperviseure',
      role: 'ItAdmin',
      password: ADMIN_PASSWORD,
    })
    const admin = (await login(rt, site, user.username, ADMIN_PASSWORD))!
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Awa',
      username: 'awa',
      role: 'Physician',
      password: 'OtherPass24',
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    upsertFacilityUserOnServer.mockClear()
    reprovePersonSession.mockClear()
    const reset = await resetUserPassword(rt, admin, ADMIN_PASSWORD, created.user.id, 'ResetPass99')
    expect(reset.ok).toBe(true)
    expect(reprovePersonSession).toHaveBeenCalledWith(site.siteId, {
      username: 'dsuperviseure',
      password: ADMIN_PASSWORD,
    })
    expect(upsertFacilityUserOnServer).toHaveBeenCalledWith(
      site.siteId,
      expect.objectContaining({ userId: created.user.id, username: 'awa' }),
    )
    // Re-proof runs before the upsert — a stale person JWT must not leave the server on the old hash.
    const reproveOrder = reprovePersonSession.mock.invocationCallOrder[0]
    const upsertOrder = upsertFacilityUserOnServer.mock.invocationCallOrder[0]
    expect(reproveOrder).toBeLessThan(upsertOrder)
  })

  it('still completes the local reset when the server push fails', async () => {
    upsertFacilityUserOnServer.mockRejectedValueOnce(new Error('network'))
    const { site, user } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Dr Superviseure',
      username: 'dsuperviseure',
      role: 'ItAdmin',
      password: ADMIN_PASSWORD,
    })
    const admin = (await login(rt, site, user.username, ADMIN_PASSWORD))!
    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Awa',
      username: 'awa2',
      role: 'Physician',
      password: 'OtherPass24',
    })
    if (!created.ok) throw new Error('setup')
    const reset = await resetUserPassword(rt, admin, ADMIN_PASSWORD, created.user.id, 'ResetPass99')
    expect(reset.ok).toBe(true)
  })

  it('creates no account when the server says another workstation already gave the identifier', async () => {
    upsertFacilityUserOnServer.mockRejectedValueOnce(new FacilityHttpError(409, 'user.username_taken'))
    const { site, user } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Dr Superviseure',
      username: 'dsuperviseure',
      role: 'ItAdmin',
      password: ADMIN_PASSWORD,
    })
    const admin = (await login(rt, site, user.username, ADMIN_PASSWORD))!

    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Aminata',
      username: 'aminata',
      role: 'MedicalSecretary',
      password: 'OtherPass24',
    })

    expect(created).toEqual({ ok: false, reason: 'username-taken' })
    const local = (await rt.db.users.toArray()).filter((u) => u.username === 'aminata')
    expect(local).toHaveLength(0)
  })

  it('creates the account on this workstation when the server cannot be reached', async () => {
    upsertFacilityUserOnServer.mockRejectedValueOnce(new Error('network'))
    const { site, user } = await enroll(rt, {
      siteName: 'CSCOM',
      codePrefix: 'CSK',
      userName: 'Dr Superviseure',
      username: 'dsuperviseure',
      role: 'ItAdmin',
      password: ADMIN_PASSWORD,
    })
    const admin = (await login(rt, site, user.username, ADMIN_PASSWORD))!

    const created = await addUser(rt, admin, ADMIN_PASSWORD, {
      name: 'Aminata',
      username: 'aminata',
      role: 'MedicalSecretary',
      password: 'OtherPass24',
    })

    expect(created.ok).toBe(true)
  })
})
