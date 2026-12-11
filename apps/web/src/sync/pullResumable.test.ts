import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { foldRemoteHlcMax, laterHlc, pullEntityType } from './pull'
import { readPullCursor } from './pullCursor'
import type { EntityPayload } from '@kenelafia/api-contract'
import { hlcFromString } from '@/core/hlc'

/**
 * Catch-up is resumable, and bounded in memory.
 *
 * On a workstation enrolling into a site with years of data, holding every entity of every page
 * (times ~28 syncable types in `pullAll`) would exhaust the tab's memory. The cursor is committed
 * per page, so an interrupted catch-up resumes from where it left off rather than from zero. The
 * watermark rule stays unchanged: once a record is left unwritten, the cursor stops below it for
 * the rest of the cycle.
 */
let db: KenelafiaDB
let counter = 0
let dbName: string

const PAGE = 500

const meta = {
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
  del: 0 as const,
  schemaVersion: 1,
}

/** Ascending HLCs, the order the server returns them in. */
function hlcAt(n: number): string {
  return `${String(1700000 + n).padStart(15, '0')}:00001:d-remote`
}

function pregnancy(n: number, over: Partial<EntityPayload> = {}): EntityPayload {
  return {
    ...meta,
    id: `preg-${n}`,
    kind: 'Pregnancy',
    patientId: 'p-1',
    lmp: '2026-06-01',
    status: 'ongoing',
    updatedAtHlc: hlcAt(n),
    ...over,
  }
}

beforeEach(() => {
  dbName = `test-pull-resumable-${counter++}`
  db = openDb(dbName)
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

/** Serves `pages` in order, then fails — standing in for a tab that dies mid-catch-up. */
function pagedFetchThenFail(pages: EntityPayload[][]): typeof fetch {
  let call = 0
  return (() => {
    const page = pages[call++]
    if (!page) return Promise.reject(new Error('network died mid-catch-up'))
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ entities: page, nextSinceHlc: page.at(-1)?.updatedAtHlc }),
    })
  }) as unknown as typeof fetch
}

describe('pull catch-up', () => {
  it('keeps the progress of the pages it DID apply when the next one fails', async () => {
    const page1 = Array.from({ length: PAGE }, (_, i) => pregnancy(i))

    await expect(
      pullEntityType(db, 'Pregnancy', {
        baseUrl: 'http://test',
        token: 'tok',
        fetchFn: pagedFetchThenFail([page1]),
      }),
    ).rejects.toThrow(/network died/)

    // The oracle: without committing the cursor per page, a full page already written to
    // IndexedDB would be re-fetched from zero, forever, on every retry.
    expect(await readPullCursor(db, 'Pregnancy')).toBe(hlcAt(PAGE - 1))
    expect(await db.pregnancies.count()).toBe(PAGE)
  })

  it('still refuses to advance past a record it could not write', async () => {
    // The watermark rule must survive the change: an unreadable shape in the middle of the page
    // freezes the cursor below it, so the tail comes back next cycle.
    const page = [
      pregnancy(0),
      pregnancy(1, { schemaVersion: 99 }), // this build cannot read it
      pregnancy(2),
    ]

    await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: pagedFetchThenFail([page]),
    })

    // Strictly below the refused record, never past it.
    expect(await readPullCursor(db, 'Pregnancy')).toBe(hlcAt(0))
  })

  it('advances normally when every record of the page was written', async () => {
    await pullEntityType(db, 'Pregnancy', {
      baseUrl: 'http://test',
      token: 'tok',
      fetchFn: pagedFetchThenFail([[pregnancy(0), pregnancy(1), pregnancy(2)]]),
    })
    expect(await readPullCursor(db, 'Pregnancy')).toBe(hlcAt(2))
  })
})

describe('clock folding — one HLC, never the entities', () => {
  const now = 1_700_000_000_000

  it('keeps the later of two stamps', () => {
    const a = hlcFromString('000000001700000:00001:d-a')
    const b = hlcFromString('000000001700001:00001:d-b')
    expect(laterHlc(a, b)).toBe(b)
    expect(laterHlc(b, a)).toBe(b)
  })

  it('breaks a tie on the counter', () => {
    const a = hlcFromString('000000001700000:00001:d-a')
    const b = hlcFromString('000000001700000:00002:d-b')
    expect(laterHlc(a, b)).toBe(b)
  })

  it('tolerates a null on either side', () => {
    const a = hlcFromString('000000001700000:00001:d-a')
    expect(laterHlc(null, a)).toBe(a)
    expect(laterHlc(a, null)).toBe(a)
    expect(laterHlc(null, null)).toBeNull()
  })

  it('folds a page into a running maximum without keeping the page', () => {
    const first = foldRemoteHlcMax([pregnancy(1), pregnancy(5)], now, null)
    const second = foldRemoteHlcMax([pregnancy(2), pregnancy(9)], now, first)
    expect(second?.lastMillis).toBe(1700000 + 9)
  })

  it('ignores an unparseable stamp instead of dropping the whole page', () => {
    const folded = foldRemoteHlcMax(
      [pregnancy(1, { updatedAtHlc: 'not-an-hlc' }), pregnancy(4)],
      now,
      null,
    )
    expect(folded?.lastMillis).toBe(1700000 + 4)
  })

  it('refuses to learn from a stamp far in the future', () => {
    // A workstation whose clock restarted ahead would otherwise contaminate the fleet permanently.
    const wild = pregnancy(1, {
      updatedAtHlc: `${String(now + 30 * 24 * 3600 * 1000).padStart(15, '0')}:00001:d-wild`,
    })
    expect(foldRemoteHlcMax([wild], now, null)).toBeNull()
  })
})
