// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { CashQueuePanel } from './CashQueuePanel'

const buildCashQueue = vi.hoisted(() => vi.fn())
vi.mock('@/repo/cashQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/cashQueue')>()),
  buildCashQueue,
}))

vi.mock('@/repo/patients', () => ({
  resolveMerged: vi.fn().mockResolvedValue(null),
}))

const rt = { db: {}, repos: {} } as unknown as AppRuntime
const session = {
  user: { id: 'u', role: 'cashier', username: 'caisse' },
  ctx: { siteId: 's', deviceId: 'd', userId: 'u', role: 'cashier' },
} as unknown as Session
const site = { siteId: 's', name: 'CSCOM' } as unknown as SiteSingleton

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('CashQueuePanel — loading ≠ empty ≠ error', () => {
  it('shows a skeleton while the queue is pending (never a blank hole)', () => {
    buildCashQueue.mockReturnValue(new Promise(() => {}))
    render(<CashQueuePanel rt={rt} session={session} site={site} onOpenInvoice={() => {}} />)
    expect(screen.getByText(S.billing.cashQueueTitle)).toBeInTheDocument()
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a load error when buildCashQueue throws', async () => {
    buildCashQueue.mockRejectedValue(new Error('db closed'))
    render(<CashQueuePanel rt={rt} session={session} site={site} onOpenInvoice={() => {}} />)
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent(S.billing.cashQueueLoadError)
    expect(screen.getByText(S.billing.cashQueueTitle)).toBeInTheDocument()
  })

  it('says that nobody is waiting to pay when the queue is genuinely empty', async () => {
    buildCashQueue.mockResolvedValue([])
    render(<CashQueuePanel rt={rt} session={session} site={site} onOpenInvoice={() => {}} />)
    expect(await screen.findByText(S.billing.cashQueueEmpty)).toBeInTheDocument()
    // The queue stays on screen, named, so the till never wonders whether it is missing.
    expect(screen.getByText(S.billing.cashQueueTitle)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
