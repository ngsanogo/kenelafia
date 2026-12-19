// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { S } from '@/i18n'
import { BillingError } from '@kenelafia/domain/errors'
import { CashClosingPanel } from './CashClosingPanel'
import { formatTypedNumber } from '@/ui/common/typedNumber'

/**
 * Cash closing panel: counted amounts, variance motif, submit / already-closed / read-only. Repo
 * arithmetic is unit-tested in `billing.test.ts`; this proves the screen wires those rules to the
 * fields the cashier fills.
 */

const mocks = vi.hoisted(() => ({
  prepareCashClosing: vi.fn(),
  closeCashDay: vi.fn(),
}))

vi.mock('@/repo/billing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/repo/billing')>()
  return {
    ...actual,
    prepareCashClosing: mocks.prepareCashClosing,
    closeCashDay: mocks.closeCashDay,
  }
})

vi.mock('@/auth/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/auth/session')>()
  return {
    ...actual,
    sessionCan: (session: Session, permission: string) => {
      const role = session.user.role
      if (permission === 'billing:manage') {
        return role === 'Cashier' || role === 'ItAdmin'
      }
      return actual.sessionCan(session, permission as never)
    },
  }
})

function makeSession(role: Session['user']['role']): Session {
  return {
    ctx: { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role },
    user: { role },
  } as unknown as Session
}

function openDraft(overrides: Record<string, unknown> = {}) {
  return {
    businessDate: '2026-10-06',
    stationSeries: 'P03',
    payments: [{ id: 'pay-1' }],
    expected: [{ method: 'cash' as const, expectedXof: 2500 }],
    uncollected: [],
    existing: null,
    ...overrides,
  }
}

beforeEach(() => {
  mocks.prepareCashClosing.mockReset()
  mocks.closeCashDay.mockReset()
  mocks.prepareCashClosing.mockResolvedValue(openDraft())
  mocks.closeCashDay.mockResolvedValue({ id: 'closing-1' })
})

afterEach(() => {
  cleanup()
})

describe('CashClosingPanel (CAI-07)', () => {
  const open = async () => {
    render(<CashClosingPanel rt={{} as AppRuntime} session={makeSession('Cashier')} onBack={() => {}} />)
    return screen.findByRole('textbox', { name: new RegExp(`^${S.billing.closingCounted}`) })
  }
  const count = (field: HTMLElement, amount: string) => {
    fireEvent.change(field, { target: { value: amount } })
    fireEvent.blur(field)
  }
  const close = () => fireEvent.click(screen.getByRole('button', { name: S.billing.closingSubmit }))

  it('waits for a count: the expected amount is shown, and never taken for what was counted', async () => {
    const field = await open()
    expect(screen.getByText(/2[\u00a0\u202f ]?500 FCFA/)).toBeInTheDocument()
    expect(field).toHaveValue('')
    expect(field).toBeRequired()
    expect(screen.queryByLabelText(S.billing.closingVarianceReason)).not.toBeInTheDocument()
  })

  it('records what was counted when it matches', async () => {
    count(await open(), '2500')
    close()
    await waitFor(() => expect(mocks.closeCashDay).toHaveBeenCalledTimes(1))
    expect(mocks.closeCashDay.mock.calls[0][2]).toMatchObject({
      businessDate: '2026-10-06',
      counts: [{ method: 'cash', countedXof: 2500 }],
      varianceReason: undefined,
    })
    expect(await screen.findByText(S.billing.closingDone)).toBeInTheDocument()
  })

  it('asks why the drawer differs, and records the reason', async () => {
    count(await open(), '2400')
    fireEvent.change(await screen.findByLabelText(S.billing.closingVarianceReason), {
      target: { value: 'Manque de 100 dans le tiroir' },
    })
    close()
    await waitFor(() => expect(mocks.closeCashDay).toHaveBeenCalled())
    expect(mocks.closeCashDay.mock.calls[0][2]).toMatchObject({
      varianceReason: 'Manque de 100 dans le tiroir',
      counts: [{ method: 'cash', countedXof: 2400 }],
    })
  })

  it('shows the new expected amount, and keeps the count, when a payment came in meanwhile', async () => {
    const field = await open()
    count(field, '2500')
    mocks.prepareCashClosing.mockResolvedValue(
      openDraft({ expected: [{ method: 'cash', expectedXof: 3500 }] }),
    )
    mocks.closeCashDay.mockRejectedValueOnce(
      new BillingError('closing-variance-unjustified', 'need reason'),
    )
    close()
    expect(await screen.findByText(S.billing.closingVarianceRequired)).toBeInTheDocument()
    expect(screen.getByText(/3[\u00a0\u202f ]?500 FCFA/)).toBeInTheDocument()
    expect(field).toHaveValue(formatTypedNumber(2500, true))
    expect(screen.getByLabelText(S.billing.closingVarianceReason)).toBeInTheDocument()
  })

  it('hides the submit control when the day is already closed', async () => {
    mocks.prepareCashClosing.mockResolvedValue(
      openDraft({
        existing: {
          id: 'c1',
          businessDate: '2026-10-06',
          stationSeries: 'P03',
          closedAt: '2026-10-06T18:00:00.000Z',
          counts: [{ method: 'cash', expectedXof: 2500, countedXof: 2500 }],
        },
      }),
    )
    render(<CashClosingPanel rt={{} as AppRuntime} session={makeSession('Cashier')} onBack={() => {}} />)
    expect(await screen.findByText(S.billing.closingAlreadyDone)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.billing.closingSubmit })).not.toBeInTheDocument()
  })

  it('is read-only for a role without billing:manage', async () => {
    render(<CashClosingPanel rt={{} as AppRuntime} session={makeSession('Nurse')} onBack={() => {}} />)
    await screen.findByText(/2[\u00a0\u202f ]?500 FCFA/)
    expect(screen.queryByRole('button', { name: S.billing.closingSubmit })).not.toBeInTheDocument()
    expect(screen.getByText(S.billing.readOnlyHint)).toBeInTheDocument()
  })
})
