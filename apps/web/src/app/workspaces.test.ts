import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Dexie from 'dexie'
import { openDb } from '@/repo/db/schema'
import { SINGLETON } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import {
  listWorkspaces,
  registerWorkspace,
  touchWorkspace,
  deleteWorkspaceData,
  newWorkspaceDbName,
  __resetWorkspaceRegistryForTests,
  type WorkspaceEntry,
} from './workspaces'

/** Facility databases created by a test, to be erased afterwards (global fake-indexeddb isolation). */
const CREATED_DBS: string[] = []

function entry(over: Partial<WorkspaceEntry> = {}): WorkspaceEntry {
  return {
    dbName: newWorkspaceDbName(),
    siteId: 'site-x',
    name: 'CSCOM Test',
    codePrefix: 'CST',
    createdAt: nowIso(),
    lastUsedAt: nowIso(),
    ...over,
  }
}

beforeEach(async () => {
  await __resetWorkspaceRegistryForTests()
})
afterEach(async () => {
  await __resetWorkspaceRegistryForTests()
  for (const n of CREATED_DBS.splice(0)) await Dexie.delete(n)
})

describe('facility registry (multi-facility)', () => {
  it('empty list when no facility is registered', async () => {
    expect(await listWorkspaces()).toEqual([])
  })

  it('registers then lists a facility', async () => {
    await registerWorkspace(entry({ name: 'Cabinet A' }))
    const ws = await listWorkspaces()
    expect(ws.map((w) => w.name)).toEqual(['Cabinet A'])
  })

  it('sorts by last opening, most recent first', async () => {
    await registerWorkspace(entry({ name: 'Ancien', lastUsedAt: '2026-01-01T00:00:00.000Z' }))
    await registerWorkspace(entry({ name: 'Récent', lastUsedAt: '2026-06-01T00:00:00.000Z' }))
    expect((await listWorkspaces()).map((w) => w.name)).toEqual(['Récent', 'Ancien'])
  })

  it('touchWorkspace brings the facility back to the top', async () => {
    const a = entry({ name: 'A', lastUsedAt: '2026-01-01T00:00:00.000Z' })
    await registerWorkspace(a)
    await registerWorkspace(entry({ name: 'B', lastUsedAt: '2026-06-01T00:00:00.000Z' }))
    expect((await listWorkspaces()).map((w) => w.name)).toEqual(['B', 'A'])
    await touchWorkspace(a.dbName) // A opened "now" → moves ahead of B
    expect((await listWorkspaces()).map((w) => w.name)).toEqual(['A', 'B'])
  })

  it('permanently deletes a facility (registry + sealed database)', async () => {
    const a = entry()
    await registerWorkspace(a)
    const db = openDb(a.dbName)
    CREATED_DBS.push(a.dbName)
    await db.singletons.put({ key: SINGLETON.device, deviceId: 'd1', createdAt: nowIso() })
    db.close()
    expect(await Dexie.exists(a.dbName)).toBe(true)

    await deleteWorkspaceData(a.dbName)
    expect(await listWorkspaces()).toEqual([])
    expect(await Dexie.exists(a.dbName)).toBe(false)
  })
})
