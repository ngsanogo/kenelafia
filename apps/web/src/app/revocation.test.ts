// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { eraseRevokedWorkstation, forgetFacilityInThisBrowser } from './revocation'
import { listWorkspaces, registerWorkspace } from './workspaces'

describe('a workstation the facility revoked (SEC-04)', () => {
  afterEach(() => localStorage.clear())

  it('forgets every per-facility value of that facility, and only of that one', () => {
    localStorage.setItem('kenelafia.booking.inbox.site-a', '[{"family":"Traoré"}]')
    localStorage.setItem('kenelafia.mfaTrust.site-a', '{}')
    localStorage.setItem('kenelafia.deactivatedUsers.site-a', '["u1"]')
    localStorage.setItem('kenelafia.booking.board.site-b', '{}')
    localStorage.setItem('kenelafia.sidebar.collapsed', '1')
    forgetFacilityInThisBrowser('site-a')
    expect(localStorage.getItem('kenelafia.booking.inbox.site-a')).toBeNull()
    expect(localStorage.getItem('kenelafia.mfaTrust.site-a')).toBeNull()
    expect(localStorage.getItem('kenelafia.deactivatedUsers.site-a')).toBeNull()
    expect(localStorage.getItem('kenelafia.booking.board.site-b')).toBe('{}')
    expect(localStorage.getItem('kenelafia.sidebar.collapsed')).toBe('1')
  })

  it('deletes the facility database and drops it from the list of this browser', async () => {
    const dbName = 'kenelafia-revoked-test'
    const db = new Dexie(dbName)
    db.version(1).stores({ notes: 'id' })
    await db.open()
    db.close()
    await registerWorkspace({
      dbName,
      siteId: 'site-a',
      name: 'Cabinet Révoqué',
      codePrefix: 'REV',
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
    })
    localStorage.setItem('kenelafia.booking.inbox.site-a', '[]')

    await eraseRevokedWorkstation(dbName, 'site-a')

    expect(await Dexie.exists(dbName)).toBe(false)
    expect((await listWorkspaces()).map((w) => w.dbName)).not.toContain(dbName)
    expect(localStorage.getItem('kenelafia.booking.inbox.site-a')).toBeNull()
  })
})
