/**
 * Pharmacy / stock, written sealed under a session DEK — a suite without a key would read sealed
 * fields straight off the raw row and stay green no matter what.
 *
 * Model under test: the movement journal is the only fact. On-hand and lots are derived on every
 * read from the movements' cleartext columns; nothing is decrypted to list the shelf.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso, todayLocalIso } from '@/core/clock'
import { addDays } from '@/clinical/obstetric'
import { pullEntityType } from '@/sync/pull'
import {
  createStockItem,
  receiveStock,
  dispenseStock,
  listStockItems,
  listStockShelf,
  recallBatch,
  ExpiredStockError,
  InsufficientStockError,
} from './pharmacy'

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0
let dbName: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

// FAR/SOON are relative to today so they never rot into the past; PAST is a fixed date far enough
// back that it never does either.
//
// TODAY is the workstation's local day, matching what the screen and the dispense guards use — not
// `nowIso().slice(0, 10)` (the UTC day), which can land on the wrong side of midnight.
const TODAY = todayLocalIso()
const FAR = addDays(TODAY, 730) // ~2 years out — the far-expiry lot
const SOON = addDays(TODAY, 30) // near-expiry but still valid — drawn first by FEFO
const PAST = '2020-01-01'

async function seedSite(target: KenelafiaDB) {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Pharmacie',
    codePrefix: 'PHA',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await target.singletons.put(site)
}

beforeEach(async () => {
  dbName = `test-pharmacy-${counter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite(db)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await db.delete()
})

/** The shelf line of one item, read the way the pharmacy screen reads it. */
async function shelfRow(itemId: string) {
  const row = (await listStockShelf(db, repos)).find((r) => r.item.id === itemId)
  if (!row) throw new Error(`item ${itemId} is not on the shelf`)
  return row
}

/**
 * An item's movements, newest first, opened through the repository (the test needs sealed fields).
 * Ties on the millisecond `at` are broken by the HLC, as `recallBatch` does, so `moves[0]` reliably
 * means "the latest".
 */
async function movementsOf(itemId: string) {
  const rows = await db.stockMovements.where('[del+stockItemId]').equals([0, itemId]).toArray()
  return (await repos.stockMovements.hydrateRows(rows)).sort((a, b) =>
    a.at !== b.at ? (a.at < b.at ? 1 : -1) : a.updatedAtHlc < b.updatedAtHlc ? 1 : -1,
  )
}

/** An item at zero, replenished into named lots. */
async function itemWithLots(lots: { qty: number; batchNumber: string; expiryDate?: string }[]) {
  const it = await createStockItem(db, repos, { label: 'ACT', unit: 'tablet' }, ctx)
  for (const l of lots) {
    await receiveStock(db, repos, it.id, l.qty, ctx, {
      batchNumber: l.batchNumber,
      expiryDate: l.expiryDate,
    })
  }
  return it
}

describe('createStockItem / listStockItems', () => {
  it('creates an item with its initial quantity', async () => {
    const it = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol 500 mg', unit: 'tablet', quantityOnHand: 100, reorderThreshold: 20 },
      ctx,
    )
    expect(it.quantityOnHand).toBe(100)
    expect((await listStockItems(db, repos)).map((x) => [x.id, x.quantityOnHand])).toEqual([
      [it.id, 100],
    ])
  })

  it('enters the opening quantity through the journal — it explains the item from the first line', async () => {
    const item = await createStockItem(
      db,
      repos,
      { label: 'Neuf', unit: 'boîte', quantityOnHand: 7 },
      ctx,
    )
    // One fact, the opening entry — the journal alone accounts for the 7.
    expect((await movementsOf(item.id)).map((m) => [m.type, m.delta])).toEqual([['in', 7]])
  })

  it('a cut before the opening movement voids the empty item so creating again does not leave a ghost', async () => {
    const cut = vi.spyOn(repos.stockMovements, 'create').mockRejectedValueOnce(new Error('power cut'))
    await expect(
      createStockItem(db, repos, { label: 'Coupe', unit: 'boîte', quantityOnHand: 5 }, ctx),
    ).rejects.toThrow('power cut')
    cut.mockRestore()

    expect(await listStockItems(db, repos)).toEqual([])
    const again = await createStockItem(
      db,
      repos,
      { label: 'Coupe', unit: 'boîte', quantityOnHand: 5 },
      ctx,
    )
    expect(again.quantityOnHand).toBe(5)
    expect((await listStockItems(db, repos)).map((x) => x.id)).toEqual([again.id])
  })
})

describe('stock movements', () => {
  it('an inbound receipt increases the stock and logs the movement', async () => {
    const it = await createStockItem(
      db,
      repos,
      { label: 'Amoxicilline', unit: 'capsule', quantityOnHand: 10 },
      ctx,
    )
    const { item } = await receiveStock(db, repos, it.id, 40, ctx, { reason: 'Réappro' })
    expect(item.quantityOnHand).toBe(50)
    // Two movements, not one: the initial quantity enters through the journal like any other
    // inbound entry, which is what lets every read derive the total.
    const moves = await movementsOf(it.id)
    expect(moves).toHaveLength(2)
    expect(moves[0].delta).toBe(40)
    expect(moves[0].type).toBe('in')
    expect(moves[0].reason).toBe('Réappro')
    expect(moves.reduce((sum, m) => sum + m.delta, 0)).toBe(item.quantityOnHand)
    expect((await shelfRow(it.id)).item.quantityOnHand).toBe(50)
  })

  it('dispensing decreases the stock', async () => {
    const it = await createStockItem(
      db,
      repos,
      { label: 'ACT', unit: 'tablet', quantityOnHand: 30 },
      ctx,
    )
    const { item } = await dispenseStock(db, repos, it.id, 6, ctx, { patientId: 'p1' })
    expect(item.quantityOnHand).toBe(24)
    const moves = await movementsOf(it.id)
    expect(moves[0].type).toBe('dispense')
    expect(moves[0].delta).toBe(-6)
    expect(moves[0].patientId).toBe('p1')
  })

  it('refuses an outbound movement that would drive the stock negative (and alters nothing)', async () => {
    const it = await createStockItem(
      db,
      repos,
      { label: 'Sérum', unit: 'flacon', quantityOnHand: 3 },
      ctx,
    )
    await expect(dispenseStock(db, repos, it.id, 5, ctx)).rejects.toBeInstanceOf(InsufficientStockError)
    // Stock unchanged, and no outbound movement added: the refusal precedes any write.
    // The only movement present is the opening entry (« Stock initial »).
    expect((await listStockItems(db, repos))[0].quantityOnHand).toBe(3)
    const moves = await movementsOf(it.id)
    expect(moves).toHaveLength(1)
    expect(moves[0].type).toBe('in')
  })

  it('refuses to dispense an expired batch, and nothing moves', async () => {
    const item = await createStockItem(
      db,
      repos,
      { label: 'Quinine', unit: 'ampoule', quantityOnHand: 10, expiryDate: '2020-01-01' },
      ctx,
    )
    await expect(dispenseStock(db, repos, item.id, 1, ctx, { patientId: 'p1' })).rejects.toBeInstanceOf(
      ExpiredStockError,
    )
    expect((await shelfRow(item.id)).item.quantityOnHand).toBe(10)
    expect(await movementsOf(item.id)).toHaveLength(1)
  })

  /**
   * Pins that a batch expiring today can still be dispensed: `isExpired` compares date strings, so
   * the guard must receive a date, not a full timestamp.
   */
  it('a batch expiring TODAY can still be dispensed — the screen and the guard agree', async () => {
    const item = await createStockItem(
      db,
      repos,
      { label: 'Amoxicilline', unit: 'capsule', quantityOnHand: 5, expiryDate: TODAY },
      ctx,
    )
    const { item: after } = await dispenseStock(db, repos, item.id, 1, ctx, { patientId: 'p1' })
    expect(after.quantityOnHand).toBe(4)
  })

  // The expiry date printed on a box is a local calendar day: the batch is usable through the end
  // of that day where the pharmacy stands. Both guards — the FEFO plan in `dispenseStock` and the
  // per-movement check in `recordStockMovement` — must agree on that day across timezones.
  //
  // Clock and timezone are both pinned, so each case means the same thing on every machine and at
  // every hour. Only `Date` is faked: the database under test still needs its real timers.
  describe.each([
    ['UTC', 'UTC'],
    ['11 hours behind UTC', 'Pacific/Pago_Pago'],
    ['14 hours ahead of UTC', 'Pacific/Kiritimati'],
  ])('expiry follows the LOCAL calendar day (%s)', (_label, zone) => {
    const originalZone = process.env.TZ

    beforeEach(() => {
      process.env.TZ = zone
      vi.useFakeTimers({ toFake: ['Date'] })
    })

    afterEach(() => {
      vi.useRealTimers()
      if (originalZone === undefined) delete process.env.TZ
      else process.env.TZ = originalZone
    })

    async function batchExpiringOn(expiryDate: string) {
      return createStockItem(
        db,
        repos,
        { label: 'Amoxicilline', unit: 'capsule', quantityOnHand: 5, expiryDate },
        ctx,
      )
    }

    it('is still dispensed in the last minute of its expiry day', async () => {
      vi.setSystemTime(new Date(2026, 6, 19, 23, 59, 30))
      const item = await batchExpiringOn('2026-07-19')

      const { item: after } = await dispenseStock(db, repos, item.id, 1, ctx, { patientId: 'p1' })

      expect(after.quantityOnHand).toBe(4)
    })

    it('is still dispensed in the first minute of its expiry day', async () => {
      vi.setSystemTime(new Date(2026, 6, 19, 0, 0, 30))
      const item = await batchExpiringOn('2026-07-19')

      const { item: after } = await dispenseStock(db, repos, item.id, 1, ctx, { patientId: 'p1' })

      expect(after.quantityOnHand).toBe(4)
    })

    it('is refused from the first minute of the following day', async () => {
      vi.setSystemTime(new Date(2026, 6, 20, 0, 0, 30))
      const item = await batchExpiringOn('2026-07-19')

      await expect(
        dispenseStock(db, repos, item.id, 1, ctx, { patientId: 'p1' }),
      ).rejects.toBeInstanceOf(ExpiredStockError)
    })
  })

  it('an INBOUND movement stays possible on an expired batch (return, write-off)', async () => {
    const item = await createStockItem(
      db,
      repos,
      { label: 'Quinine', unit: 'ampoule', quantityOnHand: 1, expiryDate: '2020-01-01' },
      ctx,
    )
    const { item: after } = await receiveStock(db, repos, item.id, 2, ctx, {
      reason: 'Retour de service',
    })
    expect(after.quantityOnHand).toBe(3)
  })
})

/**
 * Pins that every reader and every guard reads the movement journal, never a stored counter —
 * whatever the stored `quantityOnHand` says.
 */
describe('on-hand is derived from the journal on every read', () => {
  it('a peer’s dispensation applied by pull shows in the total AND the lots, with no step in between', async () => {
    const item = await createStockItem(
      db,
      repos,
      {
        label: 'Paracétamol',
        unit: 'tablet',
        quantityOnHand: 20,
        batchNumber: 'LOT-A',
        expiryDate: FAR,
      },
      ctx,
    )

    // The peer: another workstation of the same site (same DEK), with its own database.
    const peerDb = openDb(`${dbName}-peer`)
    try {
      await seedSite(peerDb)
      const peerRepos = makeRepositories(peerDb, kp)
      const peerMove = await peerRepos.stockMovements.create(
        {
          stockItemId: item.id,
          type: 'dispense',
          delta: -7,
          at: nowIso(),
          patientId: 'p-peer',
          batchNumber: 'LOT-A',
          expiryDate: FAR,
        },
        { ...ctx, deviceId: 'device-peer' },
      )
      const sealedRow = await peerDb.stockMovements.get(peerMove.id)
      // The row pull receives is the peer's sealed row; it goes through the real merge path.
      expect(sealedRow?.enc).toBeDefined()
      const fetchFn = (() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ entities: [sealedRow] }),
        })) as unknown as typeof fetch
      const report = await pullEntityType(db, 'StockMovement', {
        baseUrl: 'http://test',
        token: 'tok',
        fetchFn,
      })
      expect(report.applied).toBe(1)
    } finally {
      await peerDb.delete()
    }

    // Nothing else runs — no materialization, no repair. The next read is simply right.
    const row = await shelfRow(item.id)
    expect(row.item.quantityOnHand).toBe(13)
    expect(row.batches).toEqual([{ batchNumber: 'LOT-A', expiryDate: FAR, quantityOnHand: 13 }])
    expect((await listStockItems(db, repos)).find((x) => x.id === item.id)?.quantityOnHand).toBe(13)
  })

  it('listing the shelf decrypts NO movement (#34): every envelope can be unreadable and the shelf is still right', async () => {
    const item = await createStockItem(
      db,
      repos,
      {
        label: 'Paracétamol',
        unit: 'tablet',
        quantityOnHand: 100,
        batchNumber: 'LOT-P',
        expiryDate: FAR,
      },
      ctx,
    )
    for (let i = 0; i < 20; i++) {
      await dispenseStock(db, repos, item.id, 1, ctx)
    }

    // Rotate the envelopes between the 21 movements. Each `enc` is bound to its row id (AAD), so any
    // attempt to open one now fails AES-GCM — a listing that decrypted even a single movement, by
    // whatever method, would throw here. This is the oracle; the spies below only name the usual paths.
    const rows = await db.stockMovements.where('[del+stockItemId]').equals([0, item.id]).toArray()
    expect(rows).toHaveLength(21)
    for (let i = 0; i < rows.length; i++) {
      await db.stockMovements.update(rows[i].id, { enc: rows[(i + 1) % rows.length].enc })
    }
    // WebCrypto's standard name for a failed AES-GCM open: the tamper is real, not a missing row.
    await expect(repos.stockMovements.get(rows[0].id)).rejects.toHaveProperty('name', 'OperationError')

    const hydrateSpy = vi.spyOn(repos.stockMovements, 'hydrateRows')
    const getSpy = vi.spyOn(repos.stockMovements, 'get')
    const row = await shelfRow(item.id)
    expect(row.item.quantityOnHand).toBe(80)
    expect(row.batches).toEqual([{ batchNumber: 'LOT-P', expiryDate: FAR, quantityOnHand: 80 }])
    expect((await listStockItems(db, repos))[0].quantityOnHand).toBe(80)
    expect(hydrateSpy).not.toHaveBeenCalled()
    expect(getSpy).not.toHaveBeenCalled()
  })

  it('a WRONG stored counter is ignored — by the list, the stock guard and dispense', async () => {
    const item = await createStockItem(
      db,
      repos,
      { label: 'ORS', unit: 'sachet', quantityOnHand: 5 },
      ctx,
    )

    // Too high: the list must not show it, and it must not let a dispensation through that the shelf
    // cannot serve (nor turn "insufficient" into "expired").
    await db.stockItems.update(item.id, { quantityOnHand: 999 })
    expect((await shelfRow(item.id)).item.quantityOnHand).toBe(5)
    await expect(dispenseStock(db, repos, item.id, 6, ctx)).rejects.toBeInstanceOf(
      InsufficientStockError,
    )

    // Too low: it must not refuse a dispensation the journal can serve.
    await db.stockItems.update(item.id, { quantityOnHand: 0 })
    const { item: after } = await dispenseStock(db, repos, item.id, 5, ctx)
    expect(after.quantityOnHand).toBe(0)
    expect((await shelfRow(item.id)).item.quantityOnHand).toBe(0)
  })

  it('recording a movement is ONE write: the stored counter is never touched', async () => {
    const item = await createStockItem(
      db,
      repos,
      { label: 'Fer', unit: 'tablet', quantityOnHand: 12 },
      ctx,
    )
    await dispenseStock(db, repos, item.id, 2, ctx)
    await receiveStock(db, repos, item.id, 4, ctx)
    // Still the 0 it was born with — so a power cut cannot leave a counter out of step with the
    // journal, because there is no counter write to lose.
    expect((await db.stockItems.get(item.id))?.quantityOnHand).toBe(0)
    expect((await shelfRow(item.id)).item.quantityOnHand).toBe(14)
  })

  it('a dispensation does not journal a StockItem update — only the movement replicates', async () => {
    const it = await createStockItem(
      db,
      repos,
      { label: 'Paracétamol', unit: 'tablet', quantityOnHand: 10 },
      ctx,
    )
    const before = await db.changeLog.where('entityType').equals('StockItem').count()
    await dispenseStock(db, repos, it.id, 1, ctx)
    const after = await db.changeLog.where('entityType').equals('StockItem').count()
    expect(after).toBe(before)
    const moves = await db.changeLog.where('entityType').equals('StockMovement').count()
    expect(moves).toBeGreaterThan(0)
  })
})

describe('batch / lot management + FEFO + recall (#35)', () => {
  it('tracks per-lot on-hand, FEFO-ordered', async () => {
    const it = await itemWithLots([
      { qty: 100, batchNumber: 'LATE', expiryDate: FAR },
      { qty: 30, batchNumber: 'SOON', expiryDate: SOON },
    ])
    const { item, batches } = await shelfRow(it.id)
    expect(batches.map((b) => b.batchNumber)).toEqual(['SOON', 'LATE']) // earliest expiry first
    expect(batches.map((b) => b.quantityOnHand)).toEqual([30, 100])
    expect(item.quantityOnHand).toBe(130)
  })

  it('FEFO dispense draws earliest expiry first and SPLITS across lots (one movement per lot)', async () => {
    const it = await itemWithLots([
      { qty: 100, batchNumber: 'LATE', expiryDate: FAR },
      { qty: 6, batchNumber: 'SOON', expiryDate: SOON },
    ])
    const { item, movements } = await dispenseStock(db, repos, it.id, 10, ctx, { patientId: 'p1' })
    expect(item.quantityOnHand).toBe(96)
    expect(movements).toHaveLength(2)
    expect(movements.map((m) => [m.batchNumber, m.delta])).toEqual([
      ['SOON', -6], // the near-expiry lot is emptied first
      ['LATE', -4],
    ])
    const { batches } = await shelfRow(it.id)
    expect(batches).toEqual([{ batchNumber: 'LATE', expiryDate: FAR, quantityOnHand: 96 }]) // SOON gone
  })

  it('⛔ refuses to dispense from an expired lot; the non-expired lot still serves', async () => {
    const it = await itemWithLots([
      { qty: 100, batchNumber: 'OLD', expiryDate: PAST },
      { qty: 5, batchNumber: 'OK', expiryDate: FAR },
    ])
    // Only 5 are dispensable (100 are expired): 3 succeeds from OK…
    const { movements } = await dispenseStock(db, repos, it.id, 3, ctx, { patientId: 'p1' })
    expect(movements.map((m) => m.batchNumber)).toEqual(['OK'])
    // …but 10 cannot be served without touching the expired lot → ExpiredStock (total ≥ 10, non-expired < 10).
    await expect(dispenseStock(db, repos, it.id, 10, ctx, { patientId: 'p1' })).rejects.toBeInstanceOf(
      ExpiredStockError,
    )
  })

  it('recallBatch: lists who received a given lot, most recent first — opening only those movements', async () => {
    const it = await itemWithLots([
      { qty: 6, batchNumber: 'LOT-XYZ', expiryDate: SOON },
      { qty: 50, batchNumber: 'LOT-OTHER', expiryDate: FAR },
    ])
    await dispenseStock(db, repos, it.id, 4, ctx, { patientId: 'alice' }) // LOT-XYZ (FEFO)
    await dispenseStock(db, repos, it.id, 2, ctx, { patientId: 'bob' }) // LOT-XYZ, now empty
    await dispenseStock(db, repos, it.id, 3, ctx, { patientId: 'carol' }) // LOT-OTHER

    const hydrateSpy = vi.spyOn(repos.stockMovements, 'hydrateRows')
    const recipients = await recallBatch(db, repos, it.id, 'LOT-XYZ')
    expect(recipients.map((r) => [r.patientId, r.quantity])).toEqual([
      ['bob', 2], // most recent first
      ['alice', 4],
    ])
    // Five movements on this item; only the two outbound ones of the recalled lot were decrypted.
    expect(hydrateSpy).toHaveBeenCalledTimes(1)
    expect(hydrateSpy.mock.calls[0]?.[0].map((m) => m.delta).sort()).toEqual([-2, -4])
  })
})

describe('RBAC', () => {
  it('a physician may dispense', async () => {
    const it = await createStockItem(
      db,
      repos,
      { label: 'Fer', unit: 'tablet', quantityOnHand: 20 },
      ctx,
    )
    const { item } = await dispenseStock(db, repos, it.id, 2, { ...ctx, role: 'Physician' })
    expect(item.quantityOnHand).toBe(18)
  })
})
