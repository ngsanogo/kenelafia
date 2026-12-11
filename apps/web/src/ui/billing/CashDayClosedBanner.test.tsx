// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import { S } from '@/i18n'
import { CashDayClosedBanner } from './CashDayClosedBanner'

const isWorkstationCashDayClosed = vi.hoisted(() => vi.fn())
vi.mock('@/repo/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/billing')>()),
  isWorkstationCashDayClosed,
}))

const rt = {} as AppRuntime

beforeEach(() => {
  isWorkstationCashDayClosed.mockReset()
})
afterEach(() => cleanup())

describe('CashDayClosedBanner', () => {
  it('shows nothing when the day is not closed', async () => {
    isWorkstationCashDayClosed.mockResolvedValue(false)
    render(<CashDayClosedBanner rt={rt} />)
    await waitFor(() => expect(isWorkstationCashDayClosed).toHaveBeenCalled())
    expect(screen.queryByText(S.billing.collectAfterClosingWarning)).not.toBeInTheDocument()
  })

  it('warns when the workstation day is already closed', async () => {
    isWorkstationCashDayClosed.mockResolvedValue(true)
    render(<CashDayClosedBanner rt={rt} />)
    expect(await screen.findByText(S.billing.collectAfterClosingWarning)).toBeInTheDocument()
  })
})
