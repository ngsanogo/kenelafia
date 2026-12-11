import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { pullPurges, readPurgeCursor, type PurgeEntry } from './purgePull'

/**
 * The erasure feed is the only thing that removes a record from a workstation that did not perform
 * the erasure: a right-to-erasure record would otherwise stay intact in every other workstation's
 * IndexedDB — which, in an offline-first product, is where the data actually lives.
 */

let db: KenelafiaDB
let dbName: string
let counter = 0

beforeEach(() => {
  dbName = `test-purge-${counter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

/** A fetch that serves the feed in pages, and records what was asked for. */
function feed(pages: PurgeEntry[][]): { fetchFn: typeof fetch; calls: string[] } {
  const calls: string[] = []
  let index = 0
  const fetchFn = ((url: string) => {
    calls.push(String(url))
    const page = pages[index] ?? []
    const isLast = index >= pages.length - 1
    index++
    return Promise.resolve(
      new Response(
        JSON.stringify({
          purges: page,
          nextSince: isLast || page.length === 0 ? undefined : page[page.length - 1].seq,
          serverTime: '2026-07-22T00:00:00.000Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
  }) as unknown as typeof fetch
  return { fetchFn, calls }
}

const opts = (fetchFn: typeof fetch) => ({ baseUrl: 'https://x.test', token: 't', fetchFn })

describe('pullPurges — the order to forget reaches this workstation', () => {
  it('hard-deletes the named rows, not soft-deletes them', async () => {
    await db.patients.put({ id: 'p1', del: 0, enc: { v: 1, iv: 'a', ct: 'b' } } as never)
    await db.encounters.put({ id: 'e1', patientId: 'p1', del: 0 } as never)

    const { fetchFn } = feed([
      [
        { seq: 1, entityType: 'Patient', entityId: 'p1' },
        { seq: 2, entityType: 'Encounter', entityId: 'e1' },
      ],
    ])
    const report = await pullPurges(db, opts(fetchFn))

    expect(report.deleted).toBe(2)
    // Gone, not tombstoned: a soft delete keeps the sealed envelope, which is the PHI itself.
    expect(await db.patients.get('p1')).toBeUndefined()
    expect(await db.encounters.get('e1')).toBeUndefined()
    expect(await db.patients.where('del').equals(1).count()).toBe(0)
  })

  it('removes the attachment bytes, which live outside the entity row', async () => {
    await db.attachments.put({ id: 'a1', patientId: 'p1', del: 0 } as never)
    await db.attachmentBlobs.put({
      id: 'a1',
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'x',
    } as never)

    const { fetchFn } = feed([[{ seq: 7, entityType: 'Attachment', entityId: 'a1' }]])
    await pullPurges(db, opts(fetchFn))

    expect(await db.attachments.get('a1')).toBeUndefined()
    expect(await db.attachmentBlobs.get('a1')).toBeUndefined()
  })

  it('follows the feed to exhaustion — a partial application leaves exactly the wrong records', async () => {
    for (const id of ['p1', 'p2', 'p3']) await db.patients.put({ id, del: 0 } as never)
    const { fetchFn, calls } = feed([
      [{ seq: 1, entityType: 'Patient', entityId: 'p1' }],
      [{ seq: 2, entityType: 'Patient', entityId: 'p2' }],
      [{ seq: 3, entityType: 'Patient', entityId: 'p3' }],
    ])

    const report = await pullPurges(db, opts(fetchFn))
    expect(report.deleted).toBe(3)
    expect(await db.patients.count()).toBe(0)
    expect(calls).toHaveLength(3)
    expect(calls[1]).toContain('since=1')
    expect(calls[2]).toContain('since=2')
  })

  it('advances the cursor and never re-reads what it already applied', async () => {
    await db.patients.put({ id: 'p1', del: 0 } as never)
    const first = feed([[{ seq: 42, entityType: 'Patient', entityId: 'p1' }]])
    await pullPurges(db, opts(first.fetchFn))
    expect(await readPurgeCursor(db)).toBe(42)

    const second = feed([[]])
    const report = await pullPurges(db, opts(second.fetchFn))
    expect(second.calls[0]).toContain('since=42')
    expect(report.deleted).toBe(0)
  })

  it('is idempotent: replaying an already-applied page is a no-op, not an error', async () => {
    await db.patients.put({ id: 'p1', del: 0 } as never)
    const page: PurgeEntry[] = [{ seq: 5, entityType: 'Patient', entityId: 'p1' }]
    await pullPurges(db, opts(feed([page]).fetchFn))

    // The cursor is monotonic, so a stale page cannot rewind it — but applying one must still be safe.
    const replay = await pullPurges(db, opts(feed([page]).fetchFn))
    expect(replay.absent).toBe(1)
    expect(replay.deleted).toBe(0)
    expect(await readPurgeCursor(db)).toBe(5)
  })

  it('counts an unknown entity kind instead of silently skipping it', async () => {
    // Server and client disagreeing about what replicates means a record we cannot name — and a
    // record we cannot name is a record we cannot erase. That must be visible, not swallowed.
    const { fetchFn } = feed([[{ seq: 1, entityType: 'NotAKind', entityId: 'x' }]])
    const report = await pullPurges(db, opts(fetchFn))
    expect(report.unknownKind).toBe(1)
    expect(report.deleted).toBe(0)
  })

  it('leaves the cursor untouched when the feed cannot be reached', async () => {
    await db.patients.put({ id: 'p1', del: 0 } as never)
    const failing = (() =>
      Promise.resolve(new Response('nope', { status: 503 }))) as unknown as typeof fetch

    await expect(pullPurges(db, opts(failing))).rejects.toThrow(/fetch_purges_failed/)
    // The record is still here — and so is the cursor, so the next cycle retries the same page.
    expect(await db.patients.get('p1')).toBeDefined()
    expect(await readPurgeCursor(db)).toBe(0)
  })
})
