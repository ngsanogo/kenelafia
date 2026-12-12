// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import { ReadGuard } from '@/auth/readGuard'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S } from '@/i18n'
import { FinancialReportPanel } from './FinancialReportPanel'
import { moneyText } from '@/ui/common/moneyText'

const inFrancs = (amount: number) => moneyText(amount, 'XOF')

const mocks = vi.hoisted(() => ({
  loadFinancialReportSources: vi.fn(),
  listPatientOutstandingBalances: vi.fn(),
  downloadTextFile: vi.fn(),
}))

vi.mock('@/repo/billing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/repo/billing')>()
  return {
    ...actual,
    loadFinancialReportSources: mocks.loadFinancialReportSources,
  }
})

vi.mock('@/repo/cashQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/repo/cashQueue')>()
  return {
    ...actual,
    listPatientOutstandingBalances: mocks.listPatientOutstandingBalances,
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
  mocks.loadFinancialReportSources.mockReset()
  mocks.listPatientOutstandingBalances.mockReset()
  mocks.downloadTextFile.mockReset()
  mocks.loadFinancialReportSources.mockResolvedValue({
    payments: [
      {
        id: 'pay-1',
        invoiceId: 'inv-1',
        method: 'cash',
        amountXof: 2500,
        direction: 'in',
        receivedAt: '2026-10-05T10:00:00.000Z',
        createdBy: 'u1',
        patientId: 'p1',
        receiptNo: 'R-2026-P01-0001',
      },
    ],
    invoices: [
      {
        id: 'inv-1',
        status: 'issued',
        issuedAt: '2026-10-05T09:00:00.000Z',
        createdBy: 'u1',
        lines: [{ label: 'Consultation', category: 'consultation', unitPriceXof: 2500, quantity: 1 }],
      },
    ],
    encounterPractitioner: new Map(),
  })
  mocks.listPatientOutstandingBalances.mockResolvedValue([
    { patientId: 'p2', balanceXof: 1000, invoiceCount: 1, oldestIssuedAt: '', invoices: [] },
  ])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('FinancialReportPanel (RAP-02 / CAI-11)', () => {
  it('computes totals and exports the CSV journal', async () => {
    // The clinician is named from the account rows, read under the staff-names scope.
    const rt = {
      readGuard: new ReadGuard(),
      repos: {
        users: {
          getIncludingDeleted: (id: string) =>
            Promise.resolve(id === 'u1' ? { name: 'Dr Awa Diarra' } : undefined),
        },
      },
    } as unknown as AppRuntime
    render(<FinancialReportPanel rt={rt} site={{ name: 'CSCOM' } as SiteSingleton} onBack={vi.fn()} />)
    expect(screen.getByText(S.billing.financialTitle)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.billing.financialCompute }))
    await waitFor(() => expect(screen.getAllByText(inFrancs(2500)).length).toBeGreaterThan(0))
    expect(screen.getByText(S.billing.financialByMethod)).toBeInTheDocument()
    expect(screen.getByText(S.billing.financialCollected)).toBeInTheDocument()
    // Takings are credited to the person, never to a bare account id.
    expect(screen.getByRole('rowheader', { name: 'Dr Awa Diarra' })).toBeInTheDocument()
    expect(screen.queryByText('u1')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.billing.financialExportCsv }))
    expect(mocks.downloadTextFile).toHaveBeenCalledTimes(1)
    expect(mocks.downloadTextFile.mock.calls[0][0]).toContain('cash')
    expect(mocks.downloadTextFile.mock.calls[0][1]).toMatch(/^recettes-/)
  })
})
