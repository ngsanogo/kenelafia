import { describe, it, expect } from 'vitest'
import {
  isLowStock,
  isExpired,
  isExpiringSoon,
  deriveBatches,
  planFefo,
  nextExpiry,
  normalizeStockLabel,
  pickStockItemIdForMedicationLabel,
  summarizeShelfAlerts,
  fefoDispensePreview,
  UNSPECIFIED_BATCH,
} from './pharmacy'
import type { StockMovement } from './entities'

const mv = (
  over: Partial<StockMovement>,
): Pick<StockMovement, 'batchNumber' | 'expiryDate' | 'delta'> => ({
  delta: 0,
  ...over,
})

describe('isLowStock', () => {
  it('low stock when quantity on hand ≤ threshold', () => {
    expect(isLowStock({ quantityOnHand: 5, reorderThreshold: 10 })).toBe(true)
    expect(isLowStock({ quantityOnHand: 10, reorderThreshold: 10 })).toBe(true)
    expect(isLowStock({ quantityOnHand: 11, reorderThreshold: 10 })).toBe(false)
  })
  it('with no threshold set → never reported as low stock', () => {
    expect(isLowStock({ quantityOnHand: 0 })).toBe(false)
  })
})

describe('expiry', () => {
  it('isExpired: expired once the date has passed', () => {
    expect(isExpired({ expiryDate: '2026-01-01' }, '2026-07-13')).toBe(true)
    expect(isExpired({ expiryDate: '2026-12-01' }, '2026-07-13')).toBe(false)
    expect(isExpired({}, '2026-07-13')).toBe(false)
  })
  it('isExpiringSoon (60-day window): close to expiry or already expired', () => {
    expect(isExpiringSoon({ expiryDate: '2026-08-01' }, '2026-07-13')).toBe(true) // ~19 days
    expect(isExpiringSoon({ expiryDate: '2026-12-01' }, '2026-07-13')).toBe(false) // > 60 days
    expect(isExpiringSoon({ expiryDate: '2026-01-01' }, '2026-07-13')).toBe(true) // already expired
    expect(isExpiringSoon({}, '2026-07-13')).toBe(false)
  })
})

describe('batches derived from the movement journal (#35)', () => {
  it('nets inbound and outbound per lot, keeps only positive balances, FEFO-ordered', () => {
    const batches = deriveBatches([
      mv({ batchNumber: 'A', expiryDate: '2026-12-01', delta: 100 }),
      mv({ batchNumber: 'B', expiryDate: '2026-08-01', delta: 50 }),
      mv({ batchNumber: 'A', delta: -100 }), // lot A fully dispensed → drops off the shelf
      mv({ batchNumber: 'C', expiryDate: '2026-10-01', delta: 30 }),
    ])
    expect(batches.map((b) => b.batchNumber)).toEqual(['B', 'C']) // A gone; B (Aug) before C (Oct)
    expect(batches.find((b) => b.batchNumber === 'B')?.quantityOnHand).toBe(50)
  })

  it('groups lot-less movements under the unspecified sentinel', () => {
    const batches = deriveBatches([mv({ delta: 20 }), mv({ delta: -5 })])
    expect(batches).toEqual([{ batchNumber: UNSPECIFIED_BATCH, quantityOnHand: 15 }])
  })

  it('nextExpiry: the earliest expiry among in-stock lots', () => {
    const batches = deriveBatches([
      mv({ batchNumber: 'A', expiryDate: '2026-12-01', delta: 10 }),
      mv({ batchNumber: 'B', expiryDate: '2026-08-01', delta: 10 }),
    ])
    expect(nextExpiry(batches)).toBe('2026-08-01')
  })
})

describe('planFefo (#35)', () => {
  const today = '2026-07-13'
  it('draws earliest-expiry first, splitting across lots when one is short', () => {
    const batches = deriveBatches([
      mv({ batchNumber: 'LATE', expiryDate: '2026-12-01', delta: 100 }),
      mv({ batchNumber: 'SOON', expiryDate: '2026-08-01', delta: 6 }),
    ])
    // Need 10: take all 6 of SOON (expires first), then 4 of LATE.
    expect(planFefo(batches, 10, today)).toEqual([
      { batchNumber: 'SOON', expiryDate: '2026-08-01', take: 6 },
      { batchNumber: 'LATE', expiryDate: '2026-12-01', take: 4 },
    ])
  })

  it('⛔ skips EXPIRED lots — they never go out', () => {
    const batches = deriveBatches([
      mv({ batchNumber: 'OLD', expiryDate: '2020-01-01', delta: 100 }),
      mv({ batchNumber: 'OK', expiryDate: '2026-12-01', delta: 5 }),
    ])
    expect(planFefo(batches, 3, today)).toEqual([
      { batchNumber: 'OK', expiryDate: '2026-12-01', take: 3 },
    ])
    // Only 5 non-expired though 105 total → short ⇒ null (caller raises ExpiredStock).
    expect(planFefo(batches, 10, today)).toBeNull()
  })

  it('undated lots dispense LAST (treated as never-expiring)', () => {
    const batches = deriveBatches([
      mv({ batchNumber: 'NODATE', delta: 100 }),
      mv({ batchNumber: 'DATED', expiryDate: '2026-09-01', delta: 4 }),
    ])
    expect(planFefo(batches, 5, today)).toEqual([
      { batchNumber: 'DATED', expiryDate: '2026-09-01', take: 4 },
      { batchNumber: 'NODATE', expiryDate: undefined, take: 1 },
    ])
  })
})

describe('normalizeStockLabel + pickStockItemIdForMedicationLabel', () => {
  it('matches a stock item when labels differ only by case and spacing', () => {
    expect(normalizeStockLabel('  Paracétamol   500 mg ')).toBe('paracétamol 500 mg')
    const id = pickStockItemIdForMedicationLabel('paracétamol 500 mg', [
      { id: 'a', label: 'Amoxicilline' },
      { id: 'b', label: 'Paracétamol 500 mg' },
    ])
    expect(id).toBe('b')
  })

  it('returns undefined when no unique match', () => {
    expect(
      pickStockItemIdForMedicationLabel('Paracétamol', [
        { id: 'a', label: 'Paracétamol 500 mg' },
        { id: 'b', label: 'Paracétamol 1 g' },
      ]),
    ).toBeUndefined()
  })
})

describe('fefoDispensePreview', () => {
  const today = '2026-07-13'
  const batches = deriveBatches([
    mv({ batchNumber: 'SOON', expiryDate: '2026-08-01', delta: 6 }),
    mv({ batchNumber: 'LATE', expiryDate: '2026-12-01', delta: 100 }),
  ])

  it('returns the FEFO plan when non-expired stock is enough', () => {
    expect(fefoDispensePreview(batches, 106, 10, today)).toEqual({
      kind: 'plan',
      draws: [
        { batchNumber: 'SOON', expiryDate: '2026-08-01', take: 6 },
        { batchNumber: 'LATE', expiryDate: '2026-12-01', take: 4 },
      ],
    })
  })

  it('signals expired-only shortfall vs simple insufficient stock', () => {
    const mixed = deriveBatches([
      mv({ batchNumber: 'OLD', expiryDate: '2020-01-01', delta: 100 }),
      mv({ batchNumber: 'OK', expiryDate: '2026-12-01', delta: 5 }),
    ])
    expect(fefoDispensePreview(mixed, 105, 10, today)).toEqual({ kind: 'expiredBlocked' })
    expect(fefoDispensePreview(mixed, 4, 10, today)).toEqual({ kind: 'insufficient' })
  })
})

describe('summarizeShelfAlerts', () => {
  const today = '2026-07-13'

  it('counts low stock, expired lots and soon-to-expire lots separately', () => {
    const counts = summarizeShelfAlerts(
      [
        {
          item: { quantityOnHand: 2, reorderThreshold: 10 },
          batches: [{ batchNumber: 'OK', expiryDate: '2026-12-01', quantityOnHand: 2 }],
        },
        {
          item: { quantityOnHand: 50, reorderThreshold: undefined },
          batches: [{ batchNumber: 'OLD', expiryDate: '2020-01-01', quantityOnHand: 50 }],
        },
        {
          item: { quantityOnHand: 30, reorderThreshold: undefined },
          batches: [{ batchNumber: 'SOON', expiryDate: '2026-08-01', quantityOnHand: 30 }],
        },
      ],
      today,
    )
    expect(counts).toEqual({ low: 1, expired: 1, expiringSoon: 1 })
  })

  it('does not count an already-expired lot as expiring soon', () => {
    const counts = summarizeShelfAlerts(
      [
        {
          item: { quantityOnHand: 10, reorderThreshold: undefined },
          batches: [{ batchNumber: 'PAST', expiryDate: '2020-01-01', quantityOnHand: 10 }],
        },
      ],
      today,
    )
    expect(counts.expiringSoon).toBe(0)
    expect(counts.expired).toBe(1)
  })
})
