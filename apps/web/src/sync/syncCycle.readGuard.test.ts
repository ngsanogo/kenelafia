import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { installReadGuard } from '@/repo/db/readGuardMiddleware'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { ReadGuard } from '@/auth/readGuard'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { EntityPayload, PasswordHash, Role } from '@kenelafia/api-contract'
import { clearSyncToken, saveSyncToken } from './config'
import { syncNow } from './syncNow'
import { SyncEngine } from './engine'

/**
 * Full sync cycle under the app read guard: server sends `User` / `UserPolicy` to every role, but
 * post-pull steps must not require `admin:users` on the signed-in desk role.
 */
const SITE_ID = 'site-desk'
const BASE_URL = 'http://sync.test'

/** A stored hash's shape; never verified here. */
const FAKE_HASH: PasswordHash = {
  kdf: 'argon2id',
  hash: 'h',
  salt: 's',
  iterations: 2,
  memory: 19_456,
  parallelism: 1,
}

const remoteMeta = {
  siteId: SITE_ID,
  originDeviceId: 'd-admin',
  version: 1,
  createdAt: '2026-10-01T08:00:00.000Z',
  createdBy: 'admin-1',
  createdDevice: 'd-admin',
  updatedAt: '2026-10-01T08:00:00.000Z',
  updatedBy: 'admin-1',
  updatedDevice: 'd-admin',
  deletedAt: null,
  schemaVersion: 1,
}

const hlc = (n: number) => `${String(n).padStart(15, '0')}:00001:d-admin`

function account(id: string, username: string, role: Role, stamp: number): EntityPayload {
  return { ...remoteMeta, id, kind: 'User', name: username, username, role, updatedAtHlc: hlc(stamp) }
}

interface FakeServer {
  users: EntityPayload[]
  policies: EntityPayload[]
  purges: { seq: number; entityType: string; entityId: string }[]
  /** Entity kinds answering 500 this cycle. */
  failing: Set<string>
  urls: string[]
}

/** The sync server the cycle talks to: the routes a cycle calls, nothing else. */
function serve(server: FakeServer): typeof fetch {
  const json = (body: unknown, status = 200) =>
    Promise.resolve(
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
    )
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    server.urls.push(url)
    const path = new URL(url).pathname
    if (path === '/api/v1/health') return json({ status: 'ok', db: 'up' })
    if (path === '/api/v1/sync/push') {
      const body = JSON.parse(String(init?.body)) as { changes: { changeId: string }[] }
      const ids = body.changes.map((c) => c.changeId)
      return json({
        acked: ids,
        results: ids.map((changeId) => ({ changeId, outcome: 'applied' })),
        serverTime: '2026-10-14T09:00:00.000Z',
      })
    }
    if (path === '/api/v1/sync/purges') {
      const since = Number(new URL(url).searchParams.get('since') ?? 0)
      return json({ purges: server.purges.filter((p) => p.seq > since), serverTime: '' })
    }
    if (path.startsWith('/api/v1/sync/entities/')) {
      const kind = decodeURIComponent(path.split('/').pop()!)
      if (server.failing.has(kind)) return json({ code: 'internal' }, 500)
      const since = new URL(url).searchParams.get('sinceHlc') ?? ''
      const rows = kind === 'User' ? server.users : kind === 'UserPolicy' ? server.policies : []
      return json({ entities: rows.filter((r) => r.updatedAtHlc > since) })
    }
    // Minimal fake server: routes syncNow calls; missing status/summary falls back to pull-all.
    return json({ code: 'not_found' }, 404)
  }
}

let db: KenelafiaDB
let repos: Repositories
let guard: ReadGuard
let counter = 0
let server: FakeServer

async function signedInAs(role: Role): Promise<void> {
  db = openDb(`test-sync-guard-${counter++}`)
  guard = new ReadGuard()
  // Before the database opens, as the runtime does: a guard installed afterwards guards nothing.
  installReadGuard(db, guard)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp, guard)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: SITE_ID,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: '2026-10-01T08:00:00.000Z',
    enrolledBy: 'admin-1',
  }
  await db.singletons.put(site)
  await db.singletons.put({
    key: SINGLETON.device,
    deviceId: 'device-desk',
    createdAt: '2026-10-01T08:00:00.000Z',
  })
  // The workstation's own account, as its first sign-in wrote it (the sign-in screen's scope).
  guard.set({ kind: 'system', reason: 'test: first sign-in', permits: ['admin:users'] })
  await repos.users.create(
    { id: 'me-1', name: 'Mariam', username: 'secretaire', role, passwordHash: FAKE_HASH },
    { siteId: SITE_ID, deviceId: 'device-desk', userId: 'me-1', role },
  )
  await db.changeLog.toCollection().modify({ syncState: 'acked' })
  guard.set({ kind: 'session', ctx: { role } })
}

beforeEach(() => {
  server = {
    users: [
      account('admin-1', 'admin', 'ItAdmin', 1_000),
      account('doc-1', 'medecin', 'Physician', 1_001),
    ],
    policies: [
      {
        ...remoteMeta,
        id: 'doc-1',
        kind: 'UserPolicy',
        userId: 'doc-1',
        grant: [],
        revoke: ['billing:manage'],
        updatedAtHlc: hlc(1_002),
      },
    ],
    purges: [{ seq: 1, entityType: 'Encounter', entityId: 'enc-erased' }],
    failing: new Set(),
    urls: [],
  }
})

afterEach(async () => {
  clearSyncToken(SITE_ID)
  db.close()
  await Dexie.delete(db.name)
})

const opts = () => ({ baseUrl: BASE_URL, token: 'tok', siteId: SITE_ID, fetchFn: serve(server) })

describe.each<Role>(['MedicalSecretary', 'Cashier', 'Physician'])(
  'a sync cycle on a %s workstation (read guard on)',
  (role) => {
    it('pulls the facility’s accounts and policies and applies the erasure feed without a refusal', async () => {
      await signedInAs(role)

      const report = await syncNow(db, SITE_ID, 'device-desk', { ...opts(), readGuard: guard })

      const pulled = (kind: string) => report.pull.types.find((t) => t.entityType === kind)
      expect(pulled('User')).toMatchObject({ fetched: 2, applied: 2, forbidden: false })
      expect(pulled('UserPolicy')).toMatchObject({ fetched: 1, applied: 1, forbidden: false })
      expect(report.pull.purged).toMatchObject({ absent: 1, cursor: 1 })
      // The rows really landed: read back under an administrator's scope.
      guard.set({ kind: 'system', reason: 'test: read back', permits: ['admin:users'] })
      expect((await db.users.toArray()).map((u) => u.username).sort()).toEqual([
        'admin',
        'medecin',
        'secretaire',
      ])
      expect((await db.userPolicies.get('doc-1'))?.revoke).toEqual(['billing:manage'])
    })

    it('converges two accounts that share an identifier, keeping the one that can sign in here', async () => {
      await signedInAs(role)
      // An account created elsewhere under this workstation's own identifier.
      server.users.push(account('aaaa-twin', 'secretaire', 'MedicalSecretary', 1_003))

      const report = await syncNow(db, SITE_ID, 'device-desk', { ...opts(), readGuard: guard })

      expect(report.pull.usernameRenames.map((r) => [r.userId, r.to])).toEqual([
        ['aaaa-twin', 'secretaire-aaaa'],
      ])
    })
  },
)

describe('the sync engine on a desk workstation', () => {
  it('recovers on the next cycle: an account change no longer fails it, and the error clears', async () => {
    Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true })
    await signedInAs('MedicalSecretary')
    saveSyncToken('tok', SITE_ID)
    const engine = new SyncEngine({
      db,
      siteId: SITE_ID,
      deviceId: 'device-desk',
      syncOpts: { baseUrl: BASE_URL, fetchFn: serve(server) },
      readGuard: guard,
    })
    await engine.start()
    expect(engine.getSnapshot().lastError).toBeNull()
    expect(engine.getSnapshot().lastSuccessAt).not.toBeNull()

    // A transient server fault fails one cycle…
    server.failing.add('Patient')
    await engine.sync({ quiet: true })
    expect(engine.getSnapshot().lastError).toBe('fetch_entities_failed')

    // …and the next one, which also brings an account an administrator just created, succeeds.
    server.failing.clear()
    server.users.push(account('cash-1', 'caissier', 'Cashier', 1_010))
    const report = await engine.sync({ quiet: true })
    engine.stop()

    expect(report?.pull.types.find((t) => t.entityType === 'User')?.applied).toBe(1)
    expect(engine.getSnapshot().lastError).toBeNull()
  })
})

describe('the sync engine behind the inactivity lock', () => {
  it('asks the server nothing while the screen is locked, and resumes with a cycle that clears the error', async () => {
    Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true })
    await signedInAs('MedicalSecretary')
    saveSyncToken('tok', SITE_ID)
    let locked = false
    const engine = new SyncEngine({
      db,
      siteId: SITE_ID,
      deviceId: 'device-desk',
      syncOpts: { baseUrl: BASE_URL, fetchFn: serve(server) },
      readGuard: guard,
      paused: () => locked,
    })
    await engine.start()
    // A cycle failed just before the lock: its banner is what the person finds at the unlock.
    server.failing.add('Patient')
    await engine.sync({ quiet: true })
    expect(engine.getSnapshot().lastError).toBe('fetch_entities_failed')
    server.failing.clear()

    // The lock: the tab comes back to the front, the engine is asked for its status and a cycle.
    locked = true
    server.urls.length = 0
    await engine.refreshStatus()
    await engine.sync({ quiet: true })
    expect(server.urls).toEqual([])

    // The unlock, once the person session is proven again.
    locked = false
    const report = await engine.resume()
    engine.stop()

    expect(report).not.toBeNull()
    expect(server.urls.some((u) => u.includes('/api/v1/sync/entities/'))).toBe(true)
    expect(engine.getSnapshot().lastError).toBeNull()
  })
})
