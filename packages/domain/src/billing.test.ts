import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  estimateCoverageSplit,
  formatXof,
  invoiceBalanceXof,
  invoiceGrossXof,
  isValidQuantity,
  isValidXofAmount,
  lineTotalXof,
  paymentEffectXof,
  paymentMethodRequiresReference,
  settledXof,
  settlementStatus,
  receiptStationSeries,
  paymentsForClosing,
  expectedCashClosingCounts,
  paymentMethodCollectedAtDesk,
  uncollectedDayTotals,
  cashClosingHasVariance,
  cashClosingVarianceTotal,
  aggregatePatientOutstandingBalances,
  facilityOutstandingTotalXof,
} from './billing'
import type { InvoiceLine, PatientCoverage, Payment } from './entities'

const line = (
  unitPriceXof: number,
  quantity: number,
): Pick<InvoiceLine, 'unitPriceXof' | 'quantity'> => ({
  unitPriceXof,
  quantity,
})
const pay = (amountXof: number, direction: Payment['direction'] = 'in') => ({ amountXof, direction })

describe('amount validation', () => {
  it('a valid FCFA amount is an integer ≥ 0', () => {
    expect(isValidXofAmount(0)).toBe(true)
    expect(isValidXofAmount(2500)).toBe(true)
    expect(isValidXofAmount(-1)).toBe(false)
    expect(isValidXofAmount(12.5)).toBe(false)
    expect(isValidXofAmount(Number.NaN)).toBe(false)
    expect(isValidXofAmount(Number.POSITIVE_INFINITY)).toBe(false)
  })

  it('a valid quantity is an integer ≥ 1', () => {
    expect(isValidQuantity(1)).toBe(true)
    expect(isValidQuantity(3)).toBe(true)
    expect(isValidQuantity(0)).toBe(false)
    expect(isValidQuantity(2.5)).toBe(false)
  })
})

describe('invoice totals (integer FCFA)', () => {
  it('line total = unit price × quantity', () => {
    expect(lineTotalXof(line(1500, 2))).toBe(3000)
  })

  it('gross total = sum of the lines', () => {
    expect(invoiceGrossXof([line(2000, 1), line(1000, 3), line(500, 2)])).toBe(6000)
  })

  it('an invoice with no lines has a gross of 0', () => {
    expect(invoiceGrossXof([])).toBe(0)
  })
})

describe('settlement derived from payments', () => {
  it('a collection counts as +amount, a reversal as −amount', () => {
    expect(paymentEffectXof(pay(1000))).toBe(1000)
    expect(paymentEffectXof(pay(1000, 'reversal'))).toBe(-1000)
  })

  it('settled amount = collections minus reversals', () => {
    expect(settledXof([pay(2000), pay(1000), pay(1000, 'reversal')])).toBe(2000)
  })

  it('balance = gross − settled (can go negative on overpayment)', () => {
    const lines = [line(3000, 1)]
    expect(invoiceBalanceXof(lines, [pay(1000)])).toBe(2000)
    expect(invoiceBalanceXof(lines, [pay(4000)])).toBe(-1000)
  })

  it('settlement status: unpaid / partial / paid / overpaid', () => {
    const lines = [line(5000, 1)]
    expect(settlementStatus(lines, [])).toBe('unpaid')
    expect(settlementStatus(lines, [pay(2000)])).toBe('partial')
    expect(settlementStatus(lines, [pay(5000)])).toBe('paid')
    expect(settlementStatus(lines, [pay(6000)])).toBe('overpaid')
    // A reversal takes the invoice back from "paid" to "unpaid".
    expect(settlementStatus(lines, [pay(5000), pay(5000, 'reversal')])).toBe('unpaid')
  })

  it('a ZERO-total invoice (free-of-charge acts) is settled, not "outstanding"', () => {
    // Without this case, the `settled <= 0` guard would class a 0 balance as unpaid → a green "outstanding" badge (bug).
    expect(settlementStatus([line(0, 1)], [])).toBe('paid')
    expect(settlementStatus([], [])).toBe('paid')
    expect(settlementStatus([line(0, 1)], [pay(500)])).toBe('overpaid')
  })
})

describe('coverage estimation (NOT contractual, boundary 1.12)', () => {
  const cov = (c: Partial<PatientCoverage> & Pick<PatientCoverage, 'type'>): PatientCoverage => c

  it('always binding=false', () => {
    expect(estimateCoverageSplit(10000).binding).toBe(false)
    expect(estimateCoverageSplit(10000, cov({ type: 'amo', ratePercent: 80 })).binding).toBe(false)
  })

  it('no coverage or self-pay → the patient pays everything', () => {
    expect(estimateCoverageSplit(10000)).toMatchObject({
      coveredEstimateXof: 0,
      patientShareEstimateXof: 10000,
    })
    expect(estimateCoverageSplit(10000, cov({ type: 'self-pay' }))).toMatchObject({
      coveredEstimateXof: 0,
      patientShareEstimateXof: 10000,
    })
  })

  it('program / indigent exemption → zero patient share', () => {
    expect(estimateCoverageSplit(7500, cov({ type: 'program' }))).toMatchObject({
      coveredEstimateXof: 7500,
      patientShareEstimateXof: 0,
    })
    expect(estimateCoverageSplit(7500, cov({ type: 'indigent' }))).toMatchObject({
      coveredEstimateXof: 7500,
      patientShareEstimateXof: 0,
    })
  })

  it('insurance with a rate → covered = round(gross × rate%), the remainder falls to the patient', () => {
    const e = estimateCoverageSplit(10000, cov({ type: 'amo', ratePercent: 80 }))
    expect(e.coveredEstimateXof).toBe(8000)
    expect(e.patientShareEstimateXof).toBe(2000)
    // Rounding: 999 × 33% = 329.67 → 330; patient = 669 (the two ALWAYS sum back to the gross).
    const r = estimateCoverageSplit(999, cov({ type: 'mutual', ratePercent: 33 }))
    expect(r.coveredEstimateXof).toBe(330)
    expect(r.patientShareEstimateXof).toBe(669)
    expect(r.coveredEstimateXof + r.patientShareEstimateXof).toBe(999)
  })

  it('insurance with no rate → not estimable, the patient owes the full amount', () => {
    const e = estimateCoverageSplit(10000, cov({ type: 'amo' }))
    expect(e.rateUnknown).toBe(true)
    expect(e.patientShareEstimateXof).toBe(10000)
  })

  it('a ceiling → caps the covered share and flags it', () => {
    const e = estimateCoverageSplit(100000, cov({ type: 'amo', ratePercent: 80, ceilingXof: 50000 }))
    expect(e.coveredEstimateXof).toBe(50000)
    expect(e.patientShareEstimateXof).toBe(50000)
    expect(e.ceilingApplied).toBe(true)
    // Below the ceiling → no capping.
    expect(
      estimateCoverageSplit(10000, cov({ type: 'amo', ratePercent: 80, ceilingXof: 50000 }))
        .ceilingApplied,
    ).toBe(false)
  })

  it('a decimal ceiling (legacy data) never produces a fractional amount', () => {
    // A decimal ceilingXof → Math.floor → covered share and patient remainder stay INTEGERS and sum to the gross.
    const e = estimateCoverageSplit(10000, cov({ type: 'amo', ratePercent: 80, ceilingXof: 5000.5 }))
    expect(Number.isInteger(e.coveredEstimateXof)).toBe(true)
    expect(Number.isInteger(e.patientShareEstimateXof)).toBe(true)
    expect(e.coveredEstimateXof + e.patientShareEstimateXof).toBe(10000)
    expect(e.coveredEstimateXof).toBe(5000)
  })

  it('carries through the declared direct-billing flag', () => {
    expect(
      estimateCoverageSplit(10000, cov({ type: 'amo', ratePercent: 80, directBilling: true }))
        .directBilling,
    ).toBe(true)
  })

  /**
   * THE invariant of the split, stated once and checked at the edges: every example above uses a
   * plausible rate (80 %, 33 %), so nothing else exercises the bounds. `parsePercent` (coverage.ts)
   * clamps to [0,100], but only on the admission form — `coverage` is a replicated field of Patient
   * (entities.ts), so a record from another workstation or an older version can reach
   * `estimateCoverageSplit` with any rate. A rate above 100 would push the covered part above the
   * invoice and the patient share negative, which `formatXof` prints without complaint.
   */
  it.each([
    [0, 0, 10000, false],
    [100, 10000, 0, false],
    // Out of range = corrupt data, NOT a rate. We decline to estimate (patient owes everything and
    // the screen says "rate unknown") rather than clamp to 100 %, which would announce full
    // insurance cover on the strength of an aberrant value.
    [150, 0, 10000, true],
    [-20, 0, 10000, true],
    [Number.NaN, 0, 10000, true],
  ])(
    'rate %s%% keeps the split inside [0, gross]',
    (ratePercent, covered, patientShare, rateUnknown) => {
      const e = estimateCoverageSplit(10000, cov({ type: 'amo', ratePercent }))
      expect(e.coveredEstimateXof).toBe(covered)
      expect(e.patientShareEstimateXof).toBe(patientShare)
      expect(e.rateUnknown).toBe(rateUnknown)
    },
  )

  it('refuses a negative inherited ceiling instead of turning it into a negative cover', () => {
    const e = estimateCoverageSplit(10000, cov({ type: 'amo', ratePercent: 80, ceilingXof: -500 }))
    expect(e.coveredEstimateXof).toBe(0)
    expect(e.patientShareEstimateXof).toBe(10000)
  })

  it('never lets the two halves drift from the invoice, whatever the rate', () => {
    for (const ratePercent of [-1000, -1, 0, 1, 50, 99, 100, 101, 1000]) {
      const e = estimateCoverageSplit(7777, cov({ type: 'amo', ratePercent }))
      expect(e.coveredEstimateXof + e.patientShareEstimateXof).toBe(7777)
      expect(e.coveredEstimateXof).toBeGreaterThanOrEqual(0)
      expect(e.patientShareEstimateXof).toBeGreaterThanOrEqual(0)
    }
  })
})

describe('paymentMethodRequiresReference', () => {
  it('requires a reference for mobile money and direct billing', () => {
    expect(paymentMethodRequiresReference('mobile-money')).toBe(true)
    expect(paymentMethodRequiresReference('insurance-tp')).toBe(true)
    expect(paymentMethodRequiresReference('cash')).toBe(false)
    expect(paymentMethodRequiresReference('waiver')).toBe(false)
  })
})

describe('formatXof', () => {
  it('groups thousands with spaces and appends the FCFA suffix', () => {
    expect(formatXof(0)).toBe('0 FCFA')
    expect(formatXof(999)).toBe('999 FCFA')
    expect(formatXof(12500)).toBe('12 500 FCFA')
    expect(formatXof(1000000)).toBe('1 000 000 FCFA')
  })

  it('handles negative amounts (overpayment, reversal)', () => {
    expect(formatXof(-500)).toBe('-500 FCFA')
    expect(formatXof(-12500)).toBe('-12 500 FCFA')
  })
})

describe('outstanding balances by patient (CAI-08)', () => {
  it('rolls open invoice balances up per patient, largest debt first', () => {
    const rows = aggregatePatientOutstandingBalances([
      {
        patientId: 'p-a',
        invoiceId: 'i1',
        readableId: 'F-1',
        issuedAt: '2026-10-01T10:00:00.000Z',
        balanceXof: 2000,
      },
      {
        patientId: 'p-b',
        invoiceId: 'i2',
        readableId: 'F-2',
        issuedAt: '2026-10-02T10:00:00.000Z',
        balanceXof: 5000,
      },
      {
        patientId: 'p-a',
        invoiceId: 'i3',
        readableId: 'F-3',
        issuedAt: '2026-09-15T10:00:00.000Z',
        balanceXof: 1500,
      },
      // Settled scraps must not invent a debtor.
      {
        patientId: 'p-c',
        invoiceId: 'i4',
        readableId: 'F-4',
        issuedAt: '2026-10-03T10:00:00.000Z',
        balanceXof: 0,
      },
    ])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      patientId: 'p-b',
      balanceXof: 5000,
      invoiceCount: 1,
    })
    expect(rows[1]).toMatchObject({
      patientId: 'p-a',
      balanceXof: 3500,
      invoiceCount: 2,
      oldestIssuedAt: '2026-09-15T10:00:00.000Z',
    })
    // Oldest open invoice first inside the patient — follow-up starts there.
    expect(rows[1].invoices.map((i) => i.invoiceId)).toEqual(['i3', 'i1'])
    expect(facilityOutstandingTotalXof(rows)).toBe(8500)
  })

  it('returns an empty roll-up when nothing is owed', () => {
    expect(aggregatePatientOutstandingBalances([])).toEqual([])
    expect(facilityOutstandingTotalXof([])).toBe(0)
  })
})

describe('cash closing arithmetic (CAI-07)', () => {
  it('reads the station series out of a receipt number', () => {
    expect(receiptStationSeries('R-2026-P03-000123')).toBe('P03')
    expect(receiptStationSeries('R-2026-X0F3C-000001')).toBe('X0F3C')
    expect(receiptStationSeries('F-26-P03-0001')).toBeNull()
  })

  describe('which payments a closing counts', () => {
    // Calendar days are the workstation's: pin a zone where they match the UTC stamps below.
    beforeEach(() => {
      vi.stubEnv('TZ', 'Africa/Bamako')
    })
    afterEach(() => {
      vi.unstubAllEnvs()
    })
    const pay = (receivedAt: string, series = 'P03') => ({
      receivedAt,
      receiptNo: `R-2026-${series}-${receivedAt.slice(11, 16).replace(':', '')}`,
    })

    it('counts the day of its own workstation, never another workstation or another day', () => {
      const today = pay('2026-10-05T14:00:00.000Z')
      const other = pay('2026-10-05T15:00:00.000Z', 'P01')
      const later = pay('2026-10-07T14:00:00.000Z')
      expect(
        paymentsForClosing([today, other, later], [], {
          businessDate: '2026-10-05',
          stationSeries: 'P03',
        }),
      ).toEqual([today])
    })

    it('carries a payment taken after the day was closed into the next closing, and only that one', () => {
      const closed = [{ businessDate: '2026-10-05', closedAt: '2026-10-05T18:00:00.000Z' }]
      const before = pay('2026-10-05T17:00:00.000Z')
      const afterClose = pay('2026-10-05T19:30:00.000Z')
      const nextDay = pay('2026-10-06T09:00:00.000Z')
      const all = [before, afterClose, nextDay]

      // The closed day counted what came before its closing; the late one waits for the next.
      expect(
        paymentsForClosing(all, closed, { businessDate: '2026-10-05', stationSeries: 'P03' }),
      ).toEqual([before])
      expect(
        paymentsForClosing(all, closed, { businessDate: '2026-10-06', stationSeries: 'P03' }),
      ).toEqual([afterClose, nextDay])
      // Once the next day is closed, a later closing does not count it a second time.
      const both = [...closed, { businessDate: '2026-10-06', closedAt: '2026-10-06T18:00:00.000Z' }]
      expect(
        paymentsForClosing(all, both, { businessDate: '2026-10-07', stationSeries: 'P03' }),
      ).toEqual([])
    })

    it('leaves a payment of a day nobody closed with that day', () => {
      const unclosed = pay('2026-10-04T10:00:00.000Z')
      expect(
        paymentsForClosing([unclosed], [], { businessDate: '2026-10-05', stationSeries: 'P03' }),
      ).toEqual([])
    })
  })

  it('builds expected lines with cash always present and counted prefilled', () => {
    const counts = expectedCashClosingCounts([
      { method: 'cash', amountXof: 3000, direction: 'in' },
      { method: 'mobile-money', amountXof: 1000, direction: 'in' },
      { method: 'cash', amountXof: 500, direction: 'reversal' },
    ])
    expect(counts).toEqual([
      { method: 'cash', expectedXof: 2500, countedXof: 2500 },
      { method: 'mobile-money', expectedXof: 1000, countedXof: 1000 },
    ])
    expect(cashClosingHasVariance(counts)).toBe(false)
    expect(cashClosingHasVariance([{ expectedXof: 2500, countedXof: 2400 }])).toBe(true)
    expect(cashClosingVarianceTotal([{ expectedXof: 2500, countedXof: 2400 }])).toBe(-100)
  })

  it('never asks to count what the desk did not collect: insurer shares and waivers stand apart', () => {
    const day = [
      { method: 'cash', amountXof: 4325, direction: 'in' },
      { method: 'insurance-tp', amountXof: 4000, direction: 'in' },
      { method: 'insurance-tp', amountXof: 500, direction: 'in' },
      { method: 'waiver', amountXof: 1500, direction: 'in' },
      { method: 'waiver', amountXof: 1500, direction: 'reversal' },
    ] as const
    expect(expectedCashClosingCounts(day)).toEqual([
      { method: 'cash', expectedXof: 4325, countedXof: 4325 },
    ])
    // The waiver was granted then reversed: nothing left to show for it.
    expect(uncollectedDayTotals(day)).toEqual([{ method: 'insurance-tp', amountXof: 4500 }])
    expect(paymentMethodCollectedAtDesk('mobile-money')).toBe(true)
    expect(paymentMethodCollectedAtDesk('insurance-tp')).toBe(false)
    expect(paymentMethodCollectedAtDesk('waiver')).toBe(false)
  })
})
