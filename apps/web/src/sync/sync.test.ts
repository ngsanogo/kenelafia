/**
 * Push on sealed change-log rows needs the session DEK (`keyProvider`), same as the live engine.
 * The sync server stores full fidelity beside `enc` (trusted processor at rest under its keyring).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { WriteContext } from '@/repo/repository'
import { pushPendingChanges, selectPendingChanges } from './push'
import type { PushChangesResponse } from '@kenelafia/api-contract'

let dbCounter = 0
let db: KenelafiaDB
let dbName: string

const ctx: WriteContext = {
  siteId: 'site-sync-1',
  deviceId: 'device-sync-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Sync',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

beforeEach(async () => {
  dbName = `test-sync-${dbCounter++}`
  db = openDb(dbName)
  await seedSite()
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('pushPendingChanges', () => {
  it('pushes pending changes and marks them acked', async () => {
    const kp = await sessionKey()
    const repos = makeRepositories(db, kp)
    await repos.debugRecords.create({ label: 'sync-test', payload: 'x' }, ctx)

    const pending = await selectPendingChanges(db)
    expect(pending.length).toBe(0) // DebugRecord is not syncable

    const patient = await repos.patients.create(
      {
        family: 'Koné',
        given: ['Fatou'],
        gender: 'female',
        birthDate: '1995-03-15',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    expect(patient.id).toBeTruthy()

    const toPush = await selectPendingChanges(db)
    expect(toPush.length).toBeGreaterThan(0)

    const changeId = toPush[0].changeId
    const mockResponse: PushChangesResponse = {
      acked: [changeId],
      results: [{ changeId, outcome: 'applied' }],
      serverTime: nowIso(),
    }

    const fetchFn = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(mockResponse), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    // Same keyProvider wiring as useSyncEngine → SyncEngine → push for sealed patches.
    const report = await pushPendingChanges(db, ctx.siteId, ctx.deviceId, {
      token: 'test-token',
      personSession: 'test-person-session',
      baseUrl: 'http://sync.test',
      fetchFn: fetchFn,
      keyProvider: kp,
    })

    expect(report.acked).toBe(1)
    expect(fetchFn).toHaveBeenCalledOnce()

    const log = await db.changeLog.toArray()
    expect(log.every((e) => e.syncState === 'acked' || e.entityType === 'DebugRecord')).toBe(true)
  })

  it('refuses to push when the person session is missing', async () => {
    const kp = await sessionKey()
    const repos = makeRepositories(db, kp)
    await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1992-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      ctx,
    )
    const fetchFn = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })))
    await expect(
      pushPendingChanges(db, ctx.siteId, ctx.deviceId, {
        token: 'test-token',
        personSession: null,
        baseUrl: 'http://sync.test',
        fetchFn,
        keyProvider: kp,
      }),
    ).rejects.toMatchObject({ status: 401, message: expect.stringContaining('person_session') })
    expect(fetchFn).not.toHaveBeenCalled()
    const pending = await selectPendingChanges(db)
    expect(pending.length).toBeGreaterThan(0)
  })

  it('prioritizes User create before other pending changes (unknown_author guard)', async () => {
    const repos = makeRepositories(db, await sessionKey())
    const authorId = 'user-bootstrap-1'
    const authorCtx = { ...ctx, userId: authorId }

    await repos.patients.create(
      {
        family: 'Diallo',
        given: ['A'],
        gender: 'female',
        birthDate: '1990-01-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      authorCtx,
    )
    await repos.users.create(
      {
        id: authorId,
        name: 'Bootstrap',
        username: 'bootstrap',
        role: 'ItAdmin',
      },
      authorCtx,
    )

    const pending = await selectPendingChanges(db, 10)
    expect(pending.length).toBeGreaterThan(0)
    expect(pending.every((e) => e.entityType === 'User' && e.op === 'create')).toBe(true)
  })
})

/** A session key provider holding a fresh DEK — sync must work on SEALED rows, as it does live. */
async function sessionKey(): Promise<SessionKeyProvider> {
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  return kp
}
