import { describe, expect, it } from 'vitest'
import {
  BORDEREAU_UNASSIGNED,
  bordereauPayerKey,
  buildCoverageBordereaux,
  coverageBordereauxCsv,
  coverageBordereauxCsvFileName,
} from './coverageBordereaux'
import type { PaymentMethod } from '@kenelafia/domain/entities'

function pay(
  overrides: Partial<{
    id: string
    invoiceId: string
    method: PaymentMethod
    amountXof: number
    direction: 'in' | 'reversal'
    receivedAt: string
    reference?: string
    receiptNo?: string
    patientId: string
    insurer?: string
  }> = {},
) {
  return {
    id: 'p1',
    invoiceId: 'inv-1',
    method: 'insurance-tp' as PaymentMethod,
    amountXof: 4000,
    direction: 'in' as const,
    receivedAt: '2026-10-05T10:00:00.000Z',
    patientId: 'pat-a',
    ...overrides,
  }
}

describe('bordereauPayerKey', () => {
  it('prefers the named payer, then the coverage type, then unassigned', () => {
    expect(bordereauPayerKey({ type: 'amo', payer: 'CANAM' })).toBe('CANAM')
    expect(bordereauPayerKey({ type: 'amo' })).toBe('amo')
    expect(bordereauPayerKey({ type: 'self-pay' })).toBe(BORDEREAU_UNASSIGNED)
    expect(bordereauPayerKey(undefined)).toBe(BORDEREAU_UNASSIGNED)
  })
})

describe('buildCoverageBordereaux (CAI-10)', () => {
  it('groups settlements and claims by insurer and tracks open balances', () => {
    const invCanam = {
      id: 'inv-1',
      readableId: 'F-26-P01-0001',
      status: 'issued' as const,
      issuedAt: '2026-10-05T09:00:00.000Z',
      patientId: 'pat-a',
      lines: [{ unitPriceXof: 7000, quantity: 1 }],
      coverageSnapshot: {
        type: 'amo' as const,
        payer: 'CANAM',
        memberId: 'AMO-1',
        ratePercent: 70,
        directBilling: true,
      },
    }
    const invMutual = {
      id: 'inv-2',
      readableId: 'F-26-P01-0002',
      status: 'issued' as const,
      issuedAt: '2026-10-08T09:00:00.000Z',
      patientId: 'pat-b',
      lines: [{ unitPriceXof: 5000, quantity: 1 }],
      coverageSnapshot: { type: 'mutual' as const, payer: 'Mutuelle Santé' },
    }
    const invCash = {
      id: 'inv-3',
      readableId: 'F-26-P01-0003',
      status: 'issued' as const,
      issuedAt: '2026-10-09T09:00:00.000Z',
      patientId: 'pat-c',
      lines: [{ unitPriceXof: 2000, quantity: 1 }],
      coverageSnapshot: { type: 'self-pay' as const },
    }

    const settlements = [
      pay({
        id: 's1',
        invoiceId: 'inv-1',
        amountXof: 4000,
        reference: 'PEC CANAM 2026-0451',
        receiptNo: 'R-2026-P01-0010',
      }),
      pay({
        id: 's2',
        invoiceId: 'inv-1',
        amountXof: 500,
        direction: 'reversal',
        receivedAt: '2026-10-06T10:00:00.000Z',
        receiptNo: 'R-2026-P01-0011',
      }),
      pay({
        id: 's3',
        invoiceId: 'inv-2',
        amountXof: 1000,
        receivedAt: '2026-09-01T10:00:00.000Z',
      }),
    ]

    const paymentsByInvoice = new Map([
      [
        'inv-1',
        [
          pay({ id: 'cash', method: 'cash', amountXof: 3000 }),
          pay({ id: 's1', amountXof: 4000 }),
          pay({
            id: 's2',
            amountXof: 500,
            direction: 'reversal',
            receivedAt: '2026-10-06T10:00:00.000Z',
          }),
        ],
      ],
      ['inv-2', []],
      ['inv-3', []],
    ])

    const report = buildCoverageBordereaux({
      siteName: 'CSCOM',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      settlements,
      invoices: [invCanam, invMutual, invCash],
      paymentsByInvoice,
    })

    expect(report.settledTotalXof).toBe(3500) // 4000 − 500
    expect(report.settlementCount).toBe(2)
    expect(report.claimCount).toBe(2) // self-pay excluded

    expect(report.byInsurer).toHaveLength(2)
    const canam = report.byInsurer.find((b) => b.payerKey === 'CANAM')
    expect(canam).toBeDefined()
    expect(canam!.settledInPeriodXof).toBe(3500)
    expect(canam!.settlements).toHaveLength(2)
    expect(canam!.claims).toHaveLength(1)
    expect(canam!.claims[0].grossXof).toBe(7000)
    expect(canam!.claims[0].settledTpXof).toBe(3500)
    // cash 3000 + tp 3500 = 6500 settled → balance 500
    expect(canam!.claims[0].balanceXof).toBe(500)
    expect(canam!.claimsOpenXof).toBe(500)
    expect(canam!.settlements[0].memberId).toBe('AMO-1')

    const mutual = report.byInsurer.find((b) => b.payerKey === 'Mutuelle Santé')
    expect(mutual).toBeDefined()
    expect(mutual!.settlements).toHaveLength(0)
    expect(mutual!.claims).toHaveLength(1)
    expect(mutual!.claims[0].settledTpXof).toBe(0)
    expect(mutual!.claimsOpenXof).toBe(5000)
  })

  it('puts third-party payments without an insurance snapshot under unassigned', () => {
    const report = buildCoverageBordereaux({
      siteName: 'CSCOM',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      settlements: [pay({ id: 'orphan', invoiceId: 'inv-x', patientId: 'pat-x' })],
      invoices: [],
      paymentsByInvoice: new Map(),
    })
    expect(report.byInsurer).toHaveLength(1)
    expect(report.byInsurer[0].payerKey).toBe(BORDEREAU_UNASSIGNED)
    expect(report.byInsurer[0].settledInPeriodXof).toBe(4000)
  })

  it('groups a settlement under the insurer the cashier named, whatever the invoice says', () => {
    const report = buildCoverageBordereaux({
      siteName: 'CSCOM',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      settlements: [
        // No coverage on invoice; insurer from the settlement name.
        pay({ id: 'named', invoiceId: 'inv-x', patientId: 'pat-x', insurer: '  CANAM ' }),
        pay({
          id: 'named-rev',
          invoiceId: 'inv-x',
          patientId: 'pat-x',
          insurer: 'CANAM',
          direction: 'reversal',
          amountXof: 1000,
        }),
        pay({ id: 'older', invoiceId: 'inv-y', patientId: 'pat-y' }),
      ],
      invoices: [],
      paymentsByInvoice: new Map(),
    })
    const byKey = new Map(report.byInsurer.map((b) => [b.payerKey, b]))
    expect([...byKey.keys()].sort()).toEqual([BORDEREAU_UNASSIGNED, 'CANAM'].sort())
    expect(
      byKey
        .get('CANAM')!
        .settlements.map((s) => s.paymentId)
        .sort(),
    ).toEqual(['named', 'named-rev'])
    expect(byKey.get('CANAM')!.settledInPeriodXof).toBe(3000)
    expect(byKey.get(BORDEREAU_UNASSIGNED)!.settlements.map((s) => s.paymentId)).toEqual(['older'])
  })

  it('exports a semicolon CSV of settlements and a stable file name', () => {
    const report = buildCoverageBordereaux({
      siteName: 'CSCOM',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      settlements: [
        pay({
          reference: 'PEC;CANAM',
          receiptNo: 'R-2026-P01-0001',
        }),
      ],
      invoices: [
        {
          id: 'inv-1',
          readableId: 'F-26-P01-0001',
          status: 'issued',
          issuedAt: '2026-10-05T09:00:00.000Z',
          patientId: 'pat-a',
          lines: [{ unitPriceXof: 4000, quantity: 1 }],
          coverageSnapshot: { type: 'amo', payer: 'CANAM', memberId: 'AMO-1' },
        },
      ],
      paymentsByInvoice: new Map([['inv-1', [pay()]]]),
    })
    const csv = coverageBordereauxCsv(report, 'XOF')
    expect(csv.split('\n')[0]).toContain('payer;receivedAt')
    expect(csv).toContain('CANAM')
    expect(csv).toContain('"PEC;CANAM"')
    expect(coverageBordereauxCsvFileName(report)).toBe('bordereaux-2026-10-01_2026-10-31.csv')
  })
})
