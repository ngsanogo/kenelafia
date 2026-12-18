/**
 * The pull path must advance the local logical clock on what it observes (`hlcReceive`, called by
 * `pullEntityType`). Without it the physical component is only `Date.now()`, so a workstation
 * whose clock lags would silently lose every field race to peers.
 *
 * These tests drive the real pull path against a stubbed server, not `hlcReceive` in isolation,
 * since the call site is what matters here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type HlcSingleton } from '@kenelafia/domain/identity'
import { SCHEMA_VERSION } from '@kenelafia/domain/syncMeta'
import { pullAll, pullEntityType } from './pull'

let db: KenelafiaDB
let dbName: string
let counter = 0

/** A remote patient stamped far ahead of this station's wall clock. */
function remotePatient(hlc: string) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'Patient',
    siteId: 'site-1',
    version: 1,
    updatedAtHlc: hlc,
    deletedAt: null,
    schemaVersion: SCHEMA_VERSION,
    readableId: 'CSK-26-0001',
  }
}

function stubServer(entities: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ entities }),
      } as unknown as Response),
    ),
  )
}

async function localHlc(): Promise<{ lastMillis: number; counter: number }> {
  const rec = (await db.singletons.get(SINGLETON.hlc)) as HlcSingleton | undefined
  return rec?.state ?? { lastMillis: 0, counter: 0 }
}

beforeEach(async () => {
  dbName = `hlc-receive-${counter++}`
  db = openDb(dbName)
  await db.singletons.put({ key: SINGLETON.site, siteId: 'site-1' } as never)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  db.close()
  await Dexie.delete(dbName)
})

describe('pull advances the local logical clock', () => {
  it('adopts a remote clock that is AHEAD of this station', async () => {
    // 2 hours ahead of any plausible local wall clock in this test run.
    const ahead = Date.now() + 2 * 60 * 60 * 1000
    stubServer([remotePatient(`${String(ahead).padStart(15, '0')}:00007:dev-remote`)])

    const before = await localHlc()
    await pullEntityType(db, 'Patient')
    const after = await localHlc()

    // The station now knows about that time: its next write cannot be stamped before what it has
    // already seen — which is the whole point of a hybrid clock.
    expect(after.lastMillis).toBeGreaterThanOrEqual(ahead)
    expect(after.lastMillis).toBeGreaterThan(before.lastMillis)
  })

  it('never goes BACKWARDS on a remote clock that lags', async () => {
    await db.singletons.put({
      key: SINGLETON.hlc,
      state: { lastMillis: 9_000_000_000_000, counter: 3 },
    })

    stubServer([remotePatient('000000000000100:00001:dev-slow')])
    await pullEntityType(db, 'Patient')

    const after = await localHlc()
    expect(after.lastMillis).toBeGreaterThanOrEqual(9_000_000_000_000)
  })

  /**
   * The record is on the disk once its page is written. A clock that learned it only at the end of
   * the cycle forgot it when a later kind failed: the next edit of that record carried an older
   * stamp than the value it replaced, and the server kept the old value without a word.
   */
  it('has learned a written page even when the pull is cut further on', async () => {
    const ahead = Date.now() + 2 * 60 * 60 * 1000
    const hlc = `${String(ahead).padStart(15, '0')}:00007:dev-remote`
    const answer = (body: unknown) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(body),
      } as unknown as Response)
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string) => {
        if (input.includes('/summary')) {
          return answer({
            maxHlcByType: { Patient: hlc, Pregnancy: hlc },
            maxPurgeSeq: 0,
            serverTime: new Date().toISOString(),
          })
        }
        if (input.includes('/entities/Patient')) return answer({ entities: [remotePatient(hlc)] })
        return Promise.reject(new TypeError('network'))
      }),
    )

    await expect(pullAll(db)).rejects.toThrow('network')

    expect(await db.patients.count()).toBe(1)
    expect((await localHlc()).lastMillis).toBeGreaterThanOrEqual(ahead)
  })

  it('a malformed remote HLC is skipped, never fatal to the page', async () => {
    stubServer([remotePatient('pas-une-horloge')])
    // The row still lands; only the clock merge ignores it. A string off the wire must not take
    // down a whole pull page.
    await expect(pullEntityType(db, 'Patient')).resolves.toMatchObject({ fetched: 1 })
  })

  it('an empty page leaves the clock untouched', async () => {
    await db.singletons.put({
      key: SINGLETON.hlc,
      state: { lastMillis: 5_000_000_000_000, counter: 2 },
    })

    stubServer([])
    await pullEntityType(db, 'Patient')

    expect(await localHlc()).toEqual({ lastMillis: 5_000_000_000_000, counter: 2 })
  })

  /**
   * `hlcReceive` bumps the counter on every call. Writing its result unconditionally would make
   * the clock creep upward at every poll (the sync engine polls periodically, on reconnect and on
   * tab focus), inflating this station's stamps against its peers for no reason. The empty-page
   * test above cannot see this, since the function returns before writing; re-pulling the same row
   * is what exposes it.
   */
  it('re-pulling the same rows does NOT creep the clock upward', async () => {
    const behind = Date.now() - 60 * 60 * 1000
    stubServer([remotePatient(`${String(behind).padStart(15, '0')}:00001:dev-remote`)])

    await pullEntityType(db, 'Patient')
    const afterFirst = await localHlc()
    await pullEntityType(db, 'Patient')
    const afterSecond = await localHlc()

    expect(afterSecond).toEqual(afterFirst)
  })
})
