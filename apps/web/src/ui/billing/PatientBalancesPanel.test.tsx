// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import { S, fmt } from '@/i18n'
import { PatientBalancesPanel } from './PatientBalancesPanel'
import { moneyText } from '@/ui/common/moneyText'

const inFrancs = (amount: number) => moneyText(amount, 'XOF')

/**
 * Outstanding balances panel: facility total, one row per debtor, open an invoice. Aggregation
 * arithmetic is unit-tested in domain/billing; this proves the screen wires it.
 */

const mocks = vi.hoisted(() => ({
  listPatientOutstandingBalances: vi.fn(),
  resolveMerged: vi.fn(),
}))

vi.mock('@/repo/cashQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/repo/cashQueue')>()
  return {
    ...actual,
    listPatientOutstandingBalances: mocks.listPatientOutstandingBalances,
  }
})

vi.mock('@/repo/patients', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/repo/patients')>()
  return {
    ...actual,
    resolveMerged: mocks.resolveMerged,
  }
})

beforeEach(() => {
  mocks.listPatientOutstandingBalances.mockReset()
  mocks.resolveMerged.mockReset()
  mocks.resolveMerged.mockResolvedValue({ family: 'Traoré', given: ['Aminata'] })
})

afterEach(() => {
  cleanup()
})

describe('PatientBalancesPanel (CAI-08)', () => {
  it('shows the facility total and opens an invoice from a debtor row', async () => {
    mocks.listPatientOutstandingBalances.mockResolvedValue([
      {
        patientId: 'p1',
        balanceXof: 3500,
        invoiceCount: 2,
        oldestIssuedAt: '2026-09-15T10:00:00.000Z',
        invoices: [
          {
            invoiceId: 'inv-old',
            readableId: 'F-26-P01-0001',
            issuedAt: '2026-09-15T10:00:00.000Z',
            balanceXof: 1500,
          },
          {
            invoiceId: 'inv-new',
            readableId: 'F-26-P01-0002',
            issuedAt: '2026-10-01T10:00:00.000Z',
            balanceXof: 2000,
          },
        ],
      },
    ])
    const onOpen = vi.fn()
    render(<PatientBalancesPanel rt={{} as AppRuntime} onOpenInvoice={onOpen} />)

    expect(await screen.findByText(S.billing.balancesTitle)).toBeInTheDocument()
    expect(
      screen.getByText(fmt(S.billing.balancesSummary, { patients: 1, total: inFrancs(3500) })),
    ).toBeInTheDocument()
    expect(screen.getByText(/Traoré/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /F-26-P01-0001/ }))
    expect(onOpen).toHaveBeenCalledWith('inv-old')
  })

  it('renders nothing when no patient owes anything', async () => {
    mocks.listPatientOutstandingBalances.mockResolvedValue([])
    const { container } = render(<PatientBalancesPanel rt={{} as AppRuntime} onOpenInvoice={vi.fn()} />)
    await waitFor(() => expect(mocks.listPatientOutstandingBalances).toHaveBeenCalled())
    // Empty register: the panel stays out of the way of the recent-invoice list.
    expect(container).toBeEmptyDOMElement()
  })

  it('surfaces a load failure instead of a silent empty register', async () => {
    mocks.listPatientOutstandingBalances.mockRejectedValue(new Error('disk'))
    render(<PatientBalancesPanel rt={{} as AppRuntime} onOpenInvoice={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(S.billing.balancesLoadError)
  })
})
