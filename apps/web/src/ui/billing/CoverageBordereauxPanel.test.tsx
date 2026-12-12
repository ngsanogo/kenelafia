// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S } from '@/i18n'
import { CoverageBordereauxPanel } from './CoverageBordereauxPanel'
import { moneyText } from '@/ui/common/moneyText'

const inFrancs = (amount: number) => moneyText(amount, 'XOF')

const mocks = vi.hoisted(() => ({
  loadCoverageBordereauxSources: vi.fn(),
  downloadTextFile: vi.fn(),
}))

vi.mock('@/repo/billing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/repo/billing')>()
  return {
    ...actual,
    loadCoverageBordereauxSources: mocks.loadCoverageBordereauxSources,
  }
})

vi.mock('@/ui/common/download', () => ({
  downloadTextFile: (...args: unknown[]) => {
    mocks.downloadTextFile(...args)
  },
}))

beforeEach(() => {
  // Panel defaults to the current calendar month; pin so October fixtures stay in range.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-14T10:00:00'))
  mocks.loadCoverageBordereauxSources.mockReset()
  mocks.downloadTextFile.mockReset()
  mocks.loadCoverageBordereauxSources.mockResolvedValue({
    settlements: [
      {
        id: 'pay-1',
        invoiceId: 'inv-1',
        method: 'insurance-tp',
        amountXof: 4000,
        direction: 'in',
        receivedAt: '2026-10-05T10:00:00.000Z',
        patientId: 'p1',
        reference: 'PEC CANAM 2026-0451',
        receiptNo: 'R-2026-P01-0010',
      },
    ],
    invoices: [
      {
        id: 'inv-1',
        readableId: 'F-26-P01-0001',
        status: 'issued',
        issuedAt: '2026-10-05T09:00:00.000Z',
        patientId: 'p1',
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 7000, quantity: 1 }],
        coverageSnapshot: {
          type: 'amo',
          payer: 'CANAM',
          memberId: 'AMO-1',
          ratePercent: 70,
          directBilling: true,
        },
      },
    ],
    paymentsByInvoice: new Map([
      [
        'inv-1',
        [
          {
            id: 'cash',
            invoiceId: 'inv-1',
            method: 'cash',
            amountXof: 3000,
            direction: 'in',
            receivedAt: '2026-10-05T09:30:00.000Z',
            patientId: 'p1',
          },
          {
            id: 'pay-1',
            invoiceId: 'inv-1',
            method: 'insurance-tp',
            amountXof: 4000,
            direction: 'in',
            receivedAt: '2026-10-05T10:00:00.000Z',
            patientId: 'p1',
            reference: 'PEC CANAM 2026-0451',
          },
        ],
      ],
    ]),
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('CoverageBordereauxPanel (CAI-10)', () => {
  it('computes insurer totals and exports the bordereau CSV', async () => {
    render(
      <CoverageBordereauxPanel
        rt={{} as AppRuntime}
        site={{ name: 'CSCOM' } as SiteSingleton}
        onBack={vi.fn()}
      />,
    )
    expect(screen.getByText(S.billing.bordereauxTitle)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.billing.financialCompute }))
    await waitFor(() => expect(screen.getByText('CANAM')).toBeInTheDocument())
    expect(screen.getAllByText(inFrancs(4000)).length).toBeGreaterThan(0)
    expect(screen.getByText(S.billing.bordereauxSettlements)).toBeInTheDocument()
    expect(screen.getByText(S.billing.bordereauxClaims)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.billing.bordereauxExportCsv }))
    expect(mocks.downloadTextFile).toHaveBeenCalledTimes(1)
    expect(mocks.downloadTextFile.mock.calls[0][0]).toContain('CANAM')
    expect(mocks.downloadTextFile.mock.calls[0][1]).toMatch(/^bordereaux-/)
  })
})
