import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { saveEnabledPrograms, saveSiteContact, updateSiteSettings } from './siteSettings'
import { ForbiddenError } from '@kenelafia/api-contract'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { patchFacilitySiteConfig } from '@/api/facility'

// Every local settings save also PATCHes the server config home. The HTTP call is mocked here;
// the wire convergence is proven end-to-end in the sync-api suite.
vi.mock('@/api/facility', () => ({
  patchFacilitySiteConfig: vi.fn().mockResolvedValue(null),
}))
const patchMock = vi.mocked(patchFacilitySiteConfig)

/**
 * RBAC enforced for real: these tests call the service functions directly, proving the permission
 * check blocks a `physician` before any write and lets the administrator through.
 */

let dbCounter = 0
let db: KenelafiaDB
let dbName: string

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: 'site-1',
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: 'u-1',
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  dbName = `test-settings-${dbCounter++}`
  db = openDb(dbName)
  await seedSite()
  patchMock.mockClear()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('siteSettings — RBAC enforced for real', () => {
  it('denies a physician any settings write (guard in the service, not just in the UI)', async () => {
    await expect(saveEnabledPrograms(db, [], 'Physician')).rejects.toBeInstanceOf(ForbiddenError)
    await expect(
      updateSiteSettings(db, { moduleFlags: { pharmacy: true } }, 'Physician'),
    ).rejects.toBeInstanceOf(ForbiddenError)
    const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton
    expect(site.moduleFlags).toBeUndefined()
  })

  it('allows the administrator to persist a local-only moduleFlags seed (demo / tests)', async () => {
    const updated = await updateSiteSettings(db, { moduleFlags: { pharmacy: true } }, 'ItAdmin')
    expect(updated.moduleFlags?.pharmacy).toBe(true)
    // Facility door must not carry entitlements — no dual-write for moduleFlags.
    expect(patchMock).not.toHaveBeenCalled()
  })
})

describe('updateSiteSettings — transaction', () => {
  it('two concurrent settings writes do not clobber each other (transactional get+put)', async () => {
    await Promise.all([
      updateSiteSettings(db, { phone: '+223' }, 'ItAdmin'),
      updateSiteSettings(db, { moduleFlags: { imaging: true } }, 'ItAdmin'),
    ])
    const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton
    expect(site.phone).toBe('+223')
    expect(site.moduleFlags).toEqual({ imaging: true })
  })
})

describe('siteSettings — dual-write to the server config home (#363)', () => {
  it('pushes the config-class patch to the server, renaming enabledPrograms → enabledProgrammes', async () => {
    await saveEnabledPrograms(db, ['cpn', 'malaria'], 'ItAdmin')
    expect(patchMock).toHaveBeenCalledTimes(1)
    expect(patchMock).toHaveBeenCalledWith('site-1', { enabledProgrammes: ['cpn', 'malaria'] })
  })

  it('the contact block pushes address/city/phone', async () => {
    await saveSiteContact(db, { address: '12 rue', city: 'Demo city', phone: '+223' }, 'ItAdmin')
    expect(patchMock).toHaveBeenCalledWith('site-1', {
      address: '12 rue',
      city: 'Demo city',
      phone: '+223',
    })
  })

  it('publishes and clears a directory map point as a pair', async () => {
    const withPoint = await saveSiteContact(db, { latitude: 12.6392, longitude: -8.0029 }, 'ItAdmin')
    expect(withPoint.latitude).toBe(12.6392)
    expect(withPoint.longitude).toBe(-8.0029)
    expect(patchMock).toHaveBeenCalledWith('site-1', { latitude: 12.6392, longitude: -8.0029 })
    patchMock.mockClear()
    const cleared = await saveSiteContact(db, { latitude: null, longitude: null }, 'ItAdmin')
    expect(cleared.latitude).toBeUndefined()
    expect(cleared.longitude).toBeUndefined()
    expect(patchMock).toHaveBeenCalledWith('site-1', { latitude: null, longitude: null })
  })

  it('clearing a contact line with empty string removes it; undefined leaves it alone', async () => {
    await saveSiteContact(db, { address: '12 rue', city: 'Demo city', phone: '+223' }, 'ItAdmin')
    patchMock.mockClear()
    const cleared = await saveSiteContact(
      db,
      { address: '', city: undefined, phone: undefined },
      'ItAdmin',
    )
    expect(cleared.address).toBe('')
    expect(cleared.city).toBe('Demo city')
    expect(cleared.phone).toBe('+223')
    expect(patchMock).toHaveBeenCalledWith('site-1', { address: '' })
  })

  it('the DHIS2 mapping is stored locally AND pushed to the server config home (#364)', async () => {
    const mapping = { orgUnit: 'OU1', dataSet: 'DS1', elementMap: { cpn_total: 'abc' } }
    const updated = await updateSiteSettings(db, { dhis2Mapping: mapping }, 'ItAdmin')
    expect(updated.dhis2Mapping).toEqual(mapping)
    expect(patchMock).toHaveBeenCalledWith('site-1', { dhis2Mapping: mapping })
  })

  it('the agenda window is stored locally AND pushed to the server config home (#370)', async () => {
    const updated = await updateSiteSettings(db, { agendaStartHour: 6, agendaEndHour: 22 }, 'ItAdmin')
    expect(updated.agendaStartHour).toBe(6)
    expect(updated.agendaEndHour).toBe(22)
    expect(patchMock).toHaveBeenCalledWith('site-1', { agendaStartHour: 6, agendaEndHour: 22 })
  })

  it('a patch with no server-homed field (security only) does NOT hit the network', async () => {
    await updateSiteSettings(
      db,
      {
        security: {
          recoveryKeyEnabled: true,
          mfaNewDeviceEnabled: false,
          mfaMandatory: false,
          inactiveAccountDays: 0,
        },
      },
      'ItAdmin',
    )
    expect(patchMock).not.toHaveBeenCalled()
  })
})
