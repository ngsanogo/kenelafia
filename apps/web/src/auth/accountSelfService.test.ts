import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { openRecord, sealRecord } from '@/core/keyvault'
import { enroll } from './enrollment'
import { login, type Session } from './session'
import { changeOwnPassword, updateOwnDisplayName } from './accountSelfService'
import { verifyPassword } from '@kenelafia/api-contract'
import * as facilityApi from '@/api/facility'
import * as syncConfig from '@/sync/config'
import { installTelemetry, uninstallTelemetry } from '@/telemetry/install'
import { listTelemetry } from '@/telemetry/store'

let counter = 0
let dbName: string
let rt: AppRuntime

const PASSWORD = 'SecurePass2024!'
const NEW_PASSWORD = 'NewSecure99!'
const adminInput = {
  siteName: 'CSCOM Test',
  codePrefix: 'CSK',
  userName: 'Dr Superviseure',
  username: 'dsuperviseure',
  role: 'ItAdmin' as const,
  password: PASSWORD,
}

async function enrollAdmin(): Promise<{
  site: Awaited<ReturnType<typeof enroll>>['site']
  admin: Session
}> {
  const { site, user } = await enroll(rt, adminInput)
  const admin = await login(rt, site, user.username, PASSWORD)
  return { site, admin: admin! }
}

beforeEach(async () => {
  dbName = `test-account-${counter++}`
  rt = await createRuntime(dbName)
})
afterEach(async () => {
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('updateOwnDisplayName', () => {
  it('updates the signed-in user display name', async () => {
    const { admin } = await enrollAdmin()
    const res = await updateOwnDisplayName(rt, admin, 'Dr Awa Koné')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.user.name).toBe('Dr Awa Koné')
    expect(res.session.user.name).toBe('Dr Awa Koné')
    expect((await rt.repos.users.get(admin.user.id))?.name).toBe('Dr Awa Koné')
  })
})

describe('changeOwnPassword', () => {
  it('re-wraps the vault and keeps access to sealed data', async () => {
    const { site, admin } = await enrollAdmin()
    const blob = await sealRecord(admin.dek!, 'Patient', 'p1', { family: 'Traoré' })

    const res = await changeOwnPassword(rt, admin, PASSWORD, NEW_PASSWORD)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    const oldLogin = await login(rt, site, admin.user.username, PASSWORD)
    expect(oldLogin).toBeNull()

    const next = await login(rt, site, admin.user.username, NEW_PASSWORD)
    expect(next?.dek).toBeDefined()
    expect(await openRecord(next!.dek!, 'Patient', 'p1', blob)).toEqual({ family: 'Traoré' })
  })

  it('rejects a wrong current password', async () => {
    const { admin } = await enrollAdmin()
    const res = await changeOwnPassword(rt, admin, 'WrongPass99', NEW_PASSWORD)
    expect(res).toEqual({ ok: false, reason: 'wrong-password' })
  })
})

/**
 * Pins the contract from `accountSelfService.ts`: a password change always succeeds locally, and
 * always reports whether the server was reached.
 */
describe('changing a password when the server cannot be reached', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    // A configured server this workstation believes it can talk to.
    vi.spyOn(syncConfig, 'loadSyncToken').mockReturnValue('token-abc')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    uninstallTelemetry()
  })

  it('still changes the password locally, and reports that the server does not know', async () => {
    const { admin } = await enrollAdmin()
    await installTelemetry(rt.db)
    vi.spyOn(facilityApi, 'upsertFacilityUserOnServer').mockRejectedValue(
      new TypeError('Failed to fetch'),
    )

    const res = await changeOwnPassword(rt, admin, PASSWORD, NEW_PASSWORD)

    // 1. The local change must have happened — a caregiver offline is not blocked.
    expect(res.ok).toBe(true)
    expect(res.ok && res.serverSync).toBe('failed')
    const stored = await rt.repos.users.get(admin.user.id)
    expect(await verifyPassword(NEW_PASSWORD, stored!.passwordHash!)).toBe(true)
    expect(await verifyPassword(PASSWORD, stored!.passwordHash!)).toBe(false)

    // 2. …and the failure is counted, so a workstation silently diverging from the server is
    //    visible in the health screen instead of being invisible forever.
    const counters = await listTelemetry(rt.db)
    const pushFailed = counters.filter((c) => c.code === 'auth.credential_push_failed')
    expect(pushFailed).toHaveLength(1)
    expect(pushFailed[0].errorName).toBe('TypeError')
  })

  it('reports `synced` when the server accepts it, and pushes the NEW hash', async () => {
    const { admin } = await enrollAdmin()
    const push = vi.spyOn(facilityApi, 'upsertFacilityUserOnServer').mockResolvedValue(undefined)

    const res = await changeOwnPassword(rt, admin, PASSWORD, NEW_PASSWORD)

    expect(res.ok && res.serverSync).toBe('synced')
    expect(push).toHaveBeenCalledTimes(1)
    // The hash actually sent must be the new one — pushing the old one would "succeed" while
    // leaving the previous password live.
    const sent = push.mock.calls[0][1]
    expect(sent.userId).toBe(admin.user.id)
    expect(await verifyPassword(NEW_PASSWORD, sent.passwordHash)).toBe(true)
    expect(await verifyPassword(PASSWORD, sent.passwordHash)).toBe(false)
  })

  it('reports `offline` — not `failed` — when no server is configured', async () => {
    // Nothing was lost here: a solo workstation with no server has nowhere to diverge from, so
    // warning the caregiver would be crying wolf.
    vi.spyOn(syncConfig, 'loadSyncToken').mockReturnValue(null)
    const push = vi.spyOn(facilityApi, 'upsertFacilityUserOnServer')
    const { admin } = await enrollAdmin()

    const res = await changeOwnPassword(rt, admin, PASSWORD, NEW_PASSWORD)

    expect(res.ok && res.serverSync).toBe('offline')
    expect(push).not.toHaveBeenCalled()
  })

  it('applies the same contract to a display-name change', async () => {
    const { admin } = await enrollAdmin()
    vi.spyOn(facilityApi, 'upsertFacilityUserOnServer').mockRejectedValue(new Error('boom'))

    const res = await updateOwnDisplayName(rt, admin, 'Dr Awa Traoré')

    expect(res.ok).toBe(true)
    expect(res.ok && res.user.name).toBe('Dr Awa Traoré')
    expect(res.ok && res.serverSync).toBe('failed')
  })
})
