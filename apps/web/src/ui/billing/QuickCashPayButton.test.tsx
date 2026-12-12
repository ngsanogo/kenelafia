// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { QuickCashPayButton } from './QuickCashPayButton'
import { moneyText } from '@/ui/common/moneyText'

const inFrancs = (amount: number) => moneyText(amount, 'XOF')

const recordPayment = vi.hoisted(() => vi.fn())
const recordFullCashPayment = vi.hoisted(() => vi.fn())
vi.mock('@/repo/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/billing')>()),
  recordPayment,
  recordFullCashPayment,
}))

const rt = { db: {}, repos: {} } as unknown as AppRuntime
const session = {
  user: { id: 'u', role: 'Cashier', username: 'caisse' },
  ctx: { siteId: 's', deviceId: 'd', userId: 'u', role: 'Cashier' },
} as unknown as Session

function renderButton(onPaid = vi.fn()) {
  render(
    <QuickCashPayButton
      rt={rt}
      session={session}
      invoiceId="inv-1"
      invoiceNo="F-26-P01-0007"
      payer="Traoré Awa"
      balanceXof={2000}
      onPaid={onPaid}
    />,
  )
  return onPaid
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('QuickCashPayButton — the collect dialog', () => {
  it('collects the whole balance in cash in one press', async () => {
    recordFullCashPayment.mockResolvedValue(undefined)
    const onPaid = renderButton()
    fireEvent.click(
      screen.getByRole('button', { name: fmt(S.billing.quickPayCash, { amount: inFrancs(2000) }) }),
    )
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith('inv-1'))
    expect(recordFullCashPayment).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names the payer and the invoice, and asks the operator and reference mobile money needs', async () => {
    recordPayment.mockResolvedValue(undefined)
    const onPaid = renderButton()
    fireEvent.click(screen.getByRole('button', { name: S.billing.methodMobileMoney }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Traoré Awa')
    expect(dialog).toHaveTextContent('F-26-P01-0007')

    fireEvent.click(screen.getByRole('button', { name: S.billing.savePayment }))
    expect(await screen.findByText(S.billing.operatorRequired)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Orange Money' }))
    fireEvent.click(screen.getByRole('button', { name: S.billing.savePayment }))
    expect(await screen.findByText(S.billing.quickPayRefRequired)).toBeInTheDocument()
    expect(recordPayment).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText(S.billing.reference), { target: { value: 'OM-123' } })
    fireEvent.click(screen.getByRole('button', { name: S.billing.savePayment }))
    await waitFor(() => expect(onPaid).toHaveBeenCalledWith('inv-1'))
    expect(recordPayment.mock.calls[0][2]).toMatchObject({
      invoiceId: 'inv-1',
      method: 'mobile-money',
      mobileMoneyOperator: 'orange-money',
      amountXof: 2000,
      reference: 'OM-123',
    })
  })
})
