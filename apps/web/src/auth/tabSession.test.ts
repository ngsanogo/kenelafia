// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate } from '@/auth/session'
import { toB64 } from '@/core/keyvault'
import {
  clearTabSession,
  clearTabWorkspace,
  persistTabSession,
  persistTabWorkspace,
  readPersistedTabWorkspace,
  restoreTabSession,
} from '@/auth/tabSession'

let counter = 0
let dbName: string
let rt: AppRuntime

beforeEach(async () => {
  sessionStorage.clear()
  dbName = `test-tab-session-${counter++}`
  rt = await createRuntime(dbName)
})

afterEach(async () => {
  clearTabSession()
  clearTabWorkspace()
  rt.db.close()
  await Dexie.delete(dbName)
})

const input = {
  siteName: 'CSCOM Test',
  codePrefix: 'TST',
  userName: 'Dr. Test',
  username: 'dtest',
  role: 'Physician' as const,
  password: 'SecurePass2024!',
}

describe('tabSession (identity-only restore)', () => {
  it('restores identity without DEK after persist', async () => {
    const { site } = await enroll(rt, input)
    const auth = (await authenticate(rt, site, input.username, input.password))!
    persistTabSession(dbName, site.siteId, auth.session.user.id)

    const restored = await restoreTabSession(rt, site, dbName)
    expect(restored).not.toBeNull()
    expect(restored!.user.id).toBe(auth.session.user.id)
    expect(restored!.dek).toBeUndefined()
    expect(restored!.ctx.siteId).toBe(site.siteId)
  })

  it('carries the person name in the write context, so a clinician signs without reading accounts', async () => {
    const { site } = await enroll(rt, input)
    const auth = (await authenticate(rt, site, input.username, input.password))!
    persistTabSession(dbName, site.siteId, auth.session.user.id)

    const restored = await restoreTabSession(rt, site, dbName)

    expect(auth.session.ctx.userName).toBe(input.userName)
    expect(restored!.ctx.userName).toBe(input.userName)
  })

  it('never writes DEK bytes even when the caller still holds dekBytes', async () => {
    const { site } = await enroll(rt, input)
    const auth = (await authenticate(rt, site, input.username, input.password))!
    expect(auth.dekBytes).toBeDefined()
    persistTabSession(dbName, site.siteId, auth.session.user.id)

    const restored = await restoreTabSession(rt, site, dbName)
    expect(restored!.dek).toBeUndefined()

    const raw = sessionStorage.getItem('kenelafia.tabSession.v1') ?? ''
    expect(raw).not.toContain('dekB64')
    expect(raw).not.toContain(toB64(auth.dekBytes!))
  })

  it('returns null when workspace dbName differs', async () => {
    const { site } = await enroll(rt, input)
    const auth = (await authenticate(rt, site, input.username, input.password))!
    persistTabSession(dbName, site.siteId, auth.session.user.id)

    expect(await restoreTabSession(rt, site, 'other-db')).toBeNull()
    expect(sessionStorage.getItem('kenelafia.tabSession.v1')).not.toBeNull()
  })

  it('clears storage when siteId no longer matches', async () => {
    const { site } = await enroll(rt, input)
    const auth = (await authenticate(rt, site, input.username, input.password))!
    persistTabSession(dbName, site.siteId, auth.session.user.id)

    const wrongSite = { ...site, siteId: 'other-site' }
    expect(await restoreTabSession(rt, wrongSite, dbName)).toBeNull()
    expect(sessionStorage.getItem('kenelafia.tabSession.v1')).toBeNull()
  })

  it('clearTabSession removes persisted data', async () => {
    const { site } = await enroll(rt, input)
    const auth = (await authenticate(rt, site, input.username, input.password))!
    persistTabSession(dbName, site.siteId, auth.session.user.id)
    clearTabSession()
    expect(await restoreTabSession(rt, site, dbName)).toBeNull()
    expect(readPersistedTabWorkspace()).toBe(dbName)
  })
})

describe('tabWorkspace (refresh-safe facility restore)', () => {
  it('persists and reads the open facility dbName', () => {
    persistTabWorkspace('kenelafia-ws-abc')
    expect(readPersistedTabWorkspace()).toBe('kenelafia-ws-abc')
    clearTabWorkspace()
    expect(readPersistedTabWorkspace()).toBeNull()
  })

  it('persistTabSession also records the workspace dbName', async () => {
    const { site } = await enroll(rt, input)
    const auth = (await authenticate(rt, site, input.username, input.password))!
    persistTabSession(dbName, site.siteId, auth.session.user.id)
    expect(readPersistedTabWorkspace()).toBe(dbName)
  })
})
