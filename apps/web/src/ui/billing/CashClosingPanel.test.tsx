// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { S } from '@/i18n'
import { BillingError } from '@kenelafia/domain/errors'
import { CashClosingPanel } from './CashClosingPanel'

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
    counts: [{ method: 'cash' as const, expectedXof: 2500, countedXof: 2500 }],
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
  it('shows expected totals and lets a cashier submit a matching count', async () => {
    render(<CashClosingPanel rt={{} as AppRuntime} session={makeSession('Cashier')} onBack={() => {}} />)
    expect(await screen.findByText(S.billing.closingTitle)).toBeInTheDocument()
    expect(screen.getByText(/2[\u00a0 ]?500 FCFA/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.billing.closingSubmit }))
    await waitFor(() => expect(mocks.closeCashDay).toHaveBeenCalledTimes(1))
    expect(mocks.closeCashDay.mock.calls[0][2]).toMatchObject({
      businessDate: '2026-10-06',
      counts: [{ method: 'cash', expectedXof: 2500, countedXof: 2500 }],
    })
    expect(await screen.findByText(S.billing.closingDone)).toBeInTheDocument()
  })

  it('requires a variance motif when the counted amount differs', async () => {
    mocks.prepareCashClosing.mockResolvedValue(
      openDraft({
        counts: [{ method: 'cash', expectedXof: 2500, countedXof: 2400 }],
      }),
    )
    mocks.closeCashDay.mockRejectedValueOnce(
      new BillingError('closing-variance-unjustified', 'need reason'),
    )
    render(<CashClosingPanel rt={{} as AppRuntime} session={makeSession('Cashier')} onBack={() => {}} />)
    await screen.findByText(S.billing.closingTitle)
    expect(screen.getByLabelText(S.billing.closingVarianceReason)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.billing.closingSubmit }))
    expect(await screen.findByText(S.billing.closingVarianceRequired)).toBeInTheDocument()
  })

  it('submits the typed variance motif with the closing', async () => {
    mocks.prepareCashClosing.mockResolvedValue(
      openDraft({
        counts: [{ method: 'cash', expectedXof: 2500, countedXof: 2400 }],
      }),
    )
    render(<CashClosingPanel rt={{} as AppRuntime} session={makeSession('Cashier')} onBack={() => {}} />)
    await screen.findByText(S.billing.closingTitle)
    const reason = screen.getByLabelText(S.billing.closingVarianceReason)
    fireEvent.change(reason, { target: { value: 'Manque de 100 dans le tiroir' } })
    fireEvent.click(screen.getByRole('button', { name: S.billing.closingSubmit }))
    await waitFor(() => expect(mocks.closeCashDay).toHaveBeenCalled())
    expect(mocks.closeCashDay.mock.calls[0][2]).toMatchObject({
      varianceReason: 'Manque de 100 dans le tiroir',
      counts: [{ method: 'cash', expectedXof: 2500, countedXof: 2400 }],
    })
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
    await screen.findByText(S.billing.closingTitle)
    expect(screen.queryByRole('button', { name: S.billing.closingSubmit })).not.toBeInTheDocument()
    expect(screen.getByText(S.billing.readOnlyHint)).toBeInTheDocument()
  })
})
