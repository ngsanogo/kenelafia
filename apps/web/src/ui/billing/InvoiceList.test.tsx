// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient, Invoice } from '@kenelafia/domain/entities'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { S } from '@/i18n'
import { RECENT_INVOICE_LIMIT } from '@/repo/billing'

/**
 * Load-more pagination: the billing home list is capped at RECENT_INVOICE_LIMIT and "Afficher plus"
 * fetches the next page. The repo layer (`listRecentInvoices`, already unit-tested for its limit) is
 * mocked so this proves the component's window: it requests one more than the window (the +1 probe),
 * renders exactly the page, and drops the button once the whole set is shown.
 */

const state = vi.hoisted(() => {
  const makeInvoice = (i: number): Invoice =>
    ({
      id: `inv-${String(i).padStart(3, '0')}`,
      patientId: `pat-${i % 5}`,
      readableId: `F-${i}`,
      issuedAt: `2026-01-01T00:00:00.${String(i).padStart(3, '0')}Z`,
      status: 'issued',
      lines: [],
    }) as unknown as Invoice
  const s: { pool: Invoice[] } = { pool: [] }
  const setPool = (n: number) => {
    s.pool = Array.from({ length: n }, (_, i) => makeInvoice(i))
  }
  // The mock honours the requested limit exactly like the real Dexie `.limit()` query.
  const listRecentInvoices = vi.fn(
    (_db: unknown, _repos: unknown, limit: number = RECENT_INVOICE_LIMIT) =>
      Promise.resolve(s.pool.slice(0, limit)),
  )
  return { s, setPool, listRecentInvoices }
})

vi.mock('@/repo/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/billing')>()),
  listRecentInvoices: state.listRecentInvoices,
  listPaymentsForInvoices: vi.fn(() => Promise.resolve(new Map())),
}))
// The cash queue and balances register do their own DB reads; they are not under test here.
vi.mock('./CashQueuePanel', () => ({ CashQueuePanel: () => null }))
vi.mock('./PatientBalancesPanel', () => ({ PatientBalancesPanel: () => null }))
vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  sessionCan: () => false,
}))

import { InvoiceList } from './InvoiceList'

function runtime(): AppRuntime {
  return {
    db: {},
    repos: {
      patients: {
        getIncludingDeleted: vi.fn((id: string) =>
          Promise.resolve({ id, family: 'Fam', given: ['Giv'] } as Patient),
        ),
      },
    },
  } as unknown as AppRuntime
}

const rows = () => screen.queryAllByRole('listitem')
const loadMore = () => screen.queryByRole('button', { name: S.common.loadMore })

function renderList() {
  render(
    <InvoiceList
      rt={runtime()}
      session={{} as Session}
      site={{} as SiteSingleton}
      onOpen={vi.fn()}
      onNew={vi.fn()}
      onOpenTariffs={vi.fn()}
      onOpenClosing={vi.fn()}
      onOpenFinancial={vi.fn()}
      onOpenBordereaux={vi.fn()}
    />,
  )
}

afterEach(cleanup)
beforeEach(() => state.listRecentInvoices.mockClear())

describe('InvoiceList — load-more pagination (#303)', () => {
  it('shows one page + "Load more", fetching one MORE than the window (the +1 probe)', async () => {
    state.setPool(120)
    renderList()
    await waitFor(() => expect(rows()).toHaveLength(RECENT_INVOICE_LIMIT))
    expect(loadMore()).toBeInTheDocument()
    // Bounded probe, never an open toArray(): asks for window + 1.
    expect(state.listRecentInvoices).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      RECENT_INVOICE_LIMIT + 1,
    )
  })

  it('reveals the next page on "Load more" and hides the button once all are shown', async () => {
    state.setPool(120)
    renderList()
    await waitFor(() => expect(rows()).toHaveLength(50))

    fireEvent.click(loadMore()!)
    await waitFor(() => expect(rows()).toHaveLength(100))
    expect(state.listRecentInvoices).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 101)
    expect(loadMore()).toBeInTheDocument()

    fireEvent.click(loadMore()!)
    await waitFor(() => expect(rows()).toHaveLength(120))
    expect(loadMore()).not.toBeInTheDocument()
  })

  it('offers NO "Load more" when the whole set fits in one page', async () => {
    state.setPool(30)
    renderList()
    await waitFor(() => expect(rows()).toHaveLength(30))
    expect(loadMore()).not.toBeInTheDocument()
  })
})
