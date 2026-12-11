import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import type { EntityPayload } from '@kenelafia/api-contract'
import { SINGLETON, type SyncPullSingleton } from '@kenelafia/domain/identity'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { pullAll, pullEntityType } from './pull'
import { advancePullCursor, readPullCursor, readSeqCursor, readSyncPullState } from './pullCursor'

/**
 * A workstation asks for what the server accepted after the last change number it received
 * (ADR 0006), so that a change sent late reaches it too, whatever its clock says.
 */
let db: KenelafiaDB
let counter = 0
const keyProvider = new SessionKeyProvider()

beforeEach(async () => {
  db = openDb(`test-pull-by-seq-${counter++}`)
  keyProvider.setDek(await importDek(generateDek()))
})
afterEach(async () => {
  db.close()
  await Dexie.delete(db.name)
})

const hlcAt = (n: number) => `${String(1700000 + n).padStart(15, '0')}:00001:d-remote`

function pregnancy(id: string, clock: number, over: Partial<EntityPayload> = {}): EntityPayload {
  return {
    id,
    kind: 'Pregnancy',
    siteId: 'site-1',
    originDeviceId: 'd-remote',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'u-remote',
    createdDevice: 'd-remote',
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'u-remote',
    updatedDevice: 'd-remote',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    patientId: 'p-1',
    lmp: '2026-06-01',
    status: 'ongoing',
    updatedAtHlc: hlcAt(clock),
    ...over,
  }
}

/** Accepts records in order, like the server: each one takes the next number. */
class FakeServer {
  private rows: { seq: number; entity: EntityPayload }[] = []
  private last = 0
  readonly requests: URL[] = []
  numbers = true

  accept(...entities: EntityPayload[]): this {
    for (const entity of entities) {
      this.rows = this.rows.filter((r) => r.entity.id !== entity.id)
      this.rows.push({ seq: ++this.last, entity })
    }
    return this
  }

  readonly opts = {
    baseUrl: 'http://test',
    token: 'tok',
    keyProvider,
    fetchFn: ((input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input)
      this.requests.push(url)
      return Promise.resolve(new Response(JSON.stringify(this.answer(url)), { status: 200 }))
    }) as typeof fetch,
  }

  private answer(url: URL): unknown {
    if (url.pathname.endsWith('/summary')) {
      const clocks = this.rows.map((r) => r.entity.updatedAtHlc).sort()
      return {
        maxHlcByType: { Pregnancy: clocks.at(-1) },
        ...(this.numbers ? { maxSeqByType: { Pregnancy: this.last } } : {}),
        maxPurgeSeq: 0,
        serverTime: '2026-01-01T00:00:00.000Z',
      }
    }
    if (!url.pathname.endsWith('/entities/Pregnancy')) return { entities: [], purges: [] }
    const limit = Number(url.searchParams.get('limit'))
    if (!this.numbers || !url.searchParams.has('sinceSeq')) {
      const since = url.searchParams.get('sinceHlc') ?? ''
      const entities = this.rows
        .map((r) => r.entity)
        .filter((e) => e.updatedAtHlc > since)
        .sort((a, b) => (a.updatedAtHlc < b.updatedAtHlc ? -1 : 1))
      return { entities: entities.slice(0, limit) }
    }
    const page = this.rows
      .filter((r) => r.seq > Number(url.searchParams.get('sinceSeq')))
      .slice(0, limit)
    return {
      entities: page.map((r) => r.entity),
      changeSeqs: Object.fromEntries(page.map((r) => [r.entity.id, r.seq])),
      nextSinceSeq: page.length === limit ? page.at(-1)?.seq : undefined,
    }
  }
}

const ids = async () => (await db.pregnancies.toArray()).map((p) => p.id).sort()

describe('pull by change number', () => {
  it('receives a record sent late, whose clock is older than what it already holds', async () => {
    const server = new FakeServer().accept(pregnancy('recent', 300))
    await pullAll(db, server.opts)
    server.accept(pregnancy('late', 200))
    await pullAll(db, server.opts)

    expect(await ids()).toEqual(['late', 'recent'])
    expect(await readSeqCursor(db, 'Pregnancy')).toBe(2)
  })

  it('recovers, the first time, what the clock cursor had skipped', async () => {
    const server = new FakeServer().accept(pregnancy('skipped', 200), pregnancy('held', 300))
    await advancePullCursor(db, 'Pregnancy', hlcAt(300))
    await pullAll(db, server.opts)

    expect(await ids()).toEqual(['held', 'skipped'])
  })

  it('asks for nothing once it holds the last number', async () => {
    const server = new FakeServer().accept(pregnancy('a', 1))
    await pullAll(db, server.opts)
    server.requests.length = 0
    await pullAll(db, server.opts)

    expect(server.requests.map((u) => u.pathname.split('/').at(-1))).toEqual(['summary'])
  })

  it('goes through every page', async () => {
    const all = Array.from({ length: 1001 }, (_, i) => pregnancy(`p-${i}`, 5000 - i))
    const server = new FakeServer().accept(...all)
    await pullEntityType(db, 'Pregnancy', server.opts)

    expect(await db.pregnancies.count()).toBe(1001)
    expect(await readSeqCursor(db, 'Pregnancy')).toBe(1001)
  })

  it('stops below a record it could not write, and asks for it again', async () => {
    const server = new FakeServer().accept(
      pregnancy('a', 1),
      pregnancy('unreadable', 2, { schemaVersion: 99 }),
      pregnancy('c', 3),
    )
    await pullEntityType(db, 'Pregnancy', server.opts)

    expect(await ids()).toEqual(['a', 'c'])
    expect(await readSeqCursor(db, 'Pregnancy')).toBe(1)
  })

  it('starts again from zero when the server’s numbers have gone back', async () => {
    await pullAll(db, new FakeServer().accept(pregnancy('a', 1), pregnancy('b', 2)).opts)
    // The same facility, restored from an older backup, then used again.
    const restored = new FakeServer().accept(pregnancy('new', 3))
    await pullAll(db, restored.opts)

    expect(await ids()).toContain('new')
    expect(await readSeqCursor(db, 'Pregnancy')).toBe(1)
  })

  it('keeps the clock cursor with a server that does not number its changes', async () => {
    const server = new FakeServer().accept(pregnancy('a', 1))
    server.numbers = false
    await pullAll(db, server.opts)

    expect(await ids()).toEqual(['a'])
    expect(await readPullCursor(db, 'Pregnancy')).toBe(hlcAt(1))
    expect(await readSeqCursor(db, 'Pregnancy')).toBe(0)
  })

  it('leaves its numbered cursor alone without the facility key, then receives it all with it', async () => {
    const server = new FakeServer().accept(pregnancy('a', 1))
    const { keyProvider: _key, ...locked } = server.opts
    await pullAll(db, locked)
    expect(await ids()).toEqual(['a'])
    expect(await readSeqCursor(db, 'Pregnancy')).toBe(0)

    server.requests.length = 0
    await pullAll(db, server.opts)
    const pull = server.requests.find((u) => u.pathname.endsWith('/entities/Pregnancy'))
    expect(pull?.searchParams.get('sinceSeq')).toBe('0')
    expect(pull?.searchParams.get('merged')).toBe('1')
    expect(await readSeqCursor(db, 'Pregnancy')).toBe(1)
  })

  it('keeps every cursor when one of them moves', async () => {
    await pullAll(db, new FakeServer().accept(pregnancy('a', 1)).opts)
    const state = (await db.singletons.get(SINGLETON.syncPull)) as SyncPullSingleton
    await db.singletons.put({ ...state, purgeSeq: 7 })
    await advancePullCursor(db, 'Patient', hlcAt(9))

    expect(await readSyncPullState(db)).toEqual({
      cursors: { Patient: hlcAt(9) },
      seqCursors: { Pregnancy: 1 },
      purgeSeq: 7,
    })
  })
})
