// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { pullEntityType } from './pull'

/**
 * Pull merges facility `User` rows through sync’s own read scope; a desk role must not need
 * `admin:users` for the merge to succeed.
 */
describe('a sync pull under a role that may not read what it merges', () => {
  let rt: AppRuntime
  let dbName: string

  beforeEach(async () => {
    dbName = `test-pull-under-role-${crypto.randomUUID()}`
    rt = await createRuntime(dbName)
    rt.readGuard.set({ kind: 'session', ctx: { role: 'MedicalSecretary' } })
  })

  afterEach(async () => {
    rt.db.close()
    await Dexie.delete(dbName)
  })

  const colleague = {
    id: '00000000-0000-4000-8000-0000000000d1',
    kind: 'User',
    siteId: 'site-1',
    originDeviceId: 'd-remote',
    version: 1,
    createdAt: '2026-10-01T00:00:00.000Z',
    createdBy: 'u-admin',
    createdDevice: 'd-remote',
    updatedAt: '2026-10-01T00:00:00.000Z',
    updatedBy: 'u-admin',
    updatedDevice: 'd-remote',
    updatedAtHlc: '000000001700000:00001:d-remote',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    name: 'Dr Médecin',
    username: 'medecin',
    role: 'Physician',
  }
  const serving = (): typeof fetch =>
    (() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ entities: [colleague] }),
      })) as unknown as typeof fetch

  it('merges the accounts the server sent, through the synchronisation’s own read', async () => {
    const report = await pullEntityType(rt.db, 'User', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: serving(),
      readGuard: rt.readGuard,
    })
    expect(report.applied).toBe(1)
    // The person's own reads stay what their role allows.
    await expect(rt.repos.users.listActive()).rejects.toThrow('admin:users')
  })
})
