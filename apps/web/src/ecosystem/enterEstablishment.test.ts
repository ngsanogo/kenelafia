import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import type { FacilityLoginResponse } from '@kenelafia/api-contract'
import { createRuntime, loadSite, type AppRuntime } from '@/app/runtime'
import { clearAllSyncTokens, loadPersonSession, loadSyncToken } from '@/sync/config'
import { authenticate } from '@/auth/session'
import { EcosystemRequestError } from './ecosystemClient'
import { EntryError, enterEstablishmentFromAccount } from './enterEstablishment'
import { peekPendingEntry, setPendingEntry, takePendingEntry } from './entryIntent'
import { fakeKeyVaultServer } from '@/test/fakeKeyVaultServer'

let counter = 0
let dbName: string
let rt: AppRuntime

const remote: FacilityLoginResponse = {
  user: {
    userId: '862a5a1b-b628-443d-954f-842c6f385ac4',
    name: 'Dr Moussa',
    username: 'moussa',
    role: 'Physician',
  },
  site: {
    siteId: 'centre-sud',
    name: 'Centre Sud',
    codePrefix: 'CSD',
    verified: true,
    security: {
      recoveryKeyEnabled: false,
      mfaNewDeviceEnabled: false,
      mfaMandatory: false,
      inactiveAccountDays: 0,
    },
    config: {},
  },
  deviceToken: 'device-token',
  personSession: 'person-session-jwt',
  personSessionExpiresAt: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
  deviceEnrolled: true,
  stationNo: 3,
  serverTime: new Date().toISOString(),
}

const intent = {
  siteId: 'centre-sud',
  siteName: 'Centre Sud',
  accountLogin: 'moussa.account',
  password: 'AccountPass2026!',
}

beforeEach(async () => {
  dbName = `test-enter-establishment-${counter++}`
  rt = await createRuntime(dbName)
  // The establishment's key vault, empty until this first entry publishes the key.
  const keyVault = fakeKeyVaultServer()
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string | URL | Request, init?: RequestInit) =>
        keyVault.respond(String(url instanceof Request ? url.url : url), init) ??
        new Response('not found', { status: 404 }),
    ),
  )
})

afterEach(async () => {
  vi.unstubAllGlobals()
  clearAllSyncTokens()
  rt.db.close()
  await Dexie.delete(dbName)
})

describe('enterEstablishmentFromAccount', () => {
  it('creates the local workstation for a new establishment and signs in with the account password', async () => {
    const enter = vi.fn(async () => remote)
    const result = await enterEstablishmentFromAccount(rt, { enter }, null, intent)

    expect(enter).toHaveBeenCalledWith({
      siteId: 'centre-sud',
      password: intent.password,
      deviceId: rt.device.deviceId,
      deviceLabel: rt.device.label,
    })
    expect(result.createdSite).toBe(true)
    expect(result.site.siteId).toBe('centre-sud')
    expect(result.auth.session.user.username).toBe('moussa')
    expect(result.auth.session.user.role).toBe('Physician')
    expect(loadSyncToken('centre-sud')).toBe('device-token')
    expect(loadPersonSession('centre-sud')).toBe('person-session-jwt')
    expect((await loadSite(rt.db))?.siteId).toBe('centre-sud')
  })

  it('opens an existing workstation again when the local password is the account password', async () => {
    const first = await enterEstablishmentFromAccount(rt, { enter: async () => remote }, null, intent)
    const again = await enterEstablishmentFromAccount(
      rt,
      { enter: async () => remote },
      first.site,
      intent,
    )
    expect(again.createdSite).toBe(false)
    expect(again.auth.session.user.id).toBe(remote.user.userId)
  })

  it('stops with local_password_mismatch when the workstation was sealed with another password', async () => {
    const first = await enterEstablishmentFromAccount(rt, { enter: async () => remote }, null, intent)
    await expect(
      enterEstablishmentFromAccount(rt, { enter: async () => remote }, first.site, {
        ...intent,
        password: 'DifferentPass2026!',
      }),
    ).rejects.toMatchObject({ code: 'local_password_mismatch' })
    // The establishment's own password still opens the vault on the ordinary sign-in.
    expect(await authenticate(rt, first.site, 'moussa', intent.password)).not.toBeNull()
  })

  it('refuses a workstation already attached to another establishment', async () => {
    const first = await enterEstablishmentFromAccount(rt, { enter: async () => remote }, null, intent)
    const enter = vi.fn(async () => remote)
    await expect(
      enterEstablishmentFromAccount(rt, { enter }, first.site, { ...intent, siteId: 'cabinet-nord' }),
    ).rejects.toMatchObject({ code: 'site_mismatch' })
    expect(enter).not.toHaveBeenCalled()
  })

  it('carries the server refusal code and enrols nothing locally', async () => {
    const enter = vi.fn(async () => {
      throw new EcosystemRequestError('ecosystem.membership_required')
    })
    const failure = await enterEstablishmentFromAccount(rt, { enter }, null, intent).catch(
      (err: unknown) => err,
    )
    expect(failure).toBeInstanceOf(EntryError)
    expect((failure as EntryError).code).toBe('ecosystem.membership_required')
    expect(await loadSite(rt.db)).toBeUndefined()
    expect(loadSyncToken('centre-sud')).toBeNull()
  })
})

describe('entry intent hand-off', () => {
  it('is read once and never survives a second read', () => {
    setPendingEntry(intent)
    expect(peekPendingEntry()).toEqual(intent)
    expect(takePendingEntry()).toEqual(intent)
    expect(takePendingEntry()).toBeNull()
    expect(peekPendingEntry()).toBeNull()
  })
})
