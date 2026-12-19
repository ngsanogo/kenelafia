// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { SyncReviewPanel } from './SyncReviewPanel'
import type { ReviewReason, SyncReviewItem } from '@kenelafia/api-contract'
import { S } from '@/i18n'

const fetchReviewItems = vi.fn()
const dismissReviewItem = vi.fn()
const retryReviewItem = vi.fn()
const acknowledgeReviewItem = vi.fn()

vi.mock('@/sync/push', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/sync/push')>()),
  get fetchReviewItems() {
    return fetchReviewItems
  },
  get dismissReviewItem() {
    return dismissReviewItem
  },
  get retryReviewItem() {
    return retryReviewItem
  },
}))

vi.mock('@/repo/outbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/repo/outbox')>()),
  get acknowledgeReviewItem() {
    return acknowledgeReviewItem
  },
}))

vi.mock('@/repo/db/schema', () => ({ openDb: vi.fn() }))

const mockDb = {} as never

function itemWith(reason: ReviewReason): SyncReviewItem {
  return {
    changeId: 'c1',
    entityType: 'Patient',
    entityId: 'p1',
    op: 'update',
    reason,
    deviceLabel: 'Poste-Demo',
    createdAt: '2026-07-15T10:00:00.000Z',
  }
}

/** A reason a later sync can resolve → Retry is offered. */
const RETRYABLE = itemWith('update_without_base')
/** A reason that would re-fail identically → Retry must not be offered. */
const TERMINAL = itemWith('clinical_inplace_update')

beforeEach(() => {
  for (const m of [fetchReviewItems, dismissReviewItem, retryReviewItem, acknowledgeReviewItem]) {
    m.mockReset()
  }
})

afterEach(() => {
  vi.restoreAllMocks()
})

function renderPanel(onDismissed = vi.fn()) {
  render(<SyncReviewPanel siteId="s1" db={mockDb} onDismissed={onDismissed} />)
  return { onDismissed }
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10))
  })
}

/** Query by role: the buttons share a wrapper, whose combined text would match a plain text query. */
function retryButton() {
  return screen.queryByRole('button', { name: /Réessayer|Retry/ })
}

function dismissButton() {
  return screen.queryByRole('button', { name: /Rejeter|Dismiss/ })
}

function listing(items: SyncReviewItem[]) {
  fetchReviewItems.mockResolvedValue({ items, serverTime: new Date().toISOString() })
}

describe('SyncReviewPanel', () => {
  it('shows loading state initially', () => {
    fetchReviewItems.mockReturnValue(new Promise(() => {}))
    renderPanel()
    expect(screen.getByText(/Chargement|Loading/)).toBeTruthy()
  })

  it('shows empty state when no review items', async () => {
    listing([])
    renderPanel()
    await settle()
    expect(screen.getByText(/Aucun conflit|No pending/)).toBeTruthy()
  })

  it('lists an item with a human-readable reason, never the raw code', async () => {
    listing([TERMINAL])
    renderPanel()
    await settle()
    expect(screen.getByText('Modification · Patient')).toBeTruthy()
    expect(screen.getByText(/Poste : Poste-Demo/)).toBeTruthy()
    expect(screen.queryByText(new RegExp(TERMINAL.createdAt))).toBeNull()
    // The operator gets a sentence explaining what happened...
    expect(
      screen.getByText(/Une donnée clinique déjà enregistrée ne peut pas être réécrite/),
    ).toBeTruthy()
    // ...and never the internal identifier.
    expect(screen.queryByText(/clinical_inplace_update/)).toBeNull()
  })

  it('shows error when fetchReviewItems fails', async () => {
    fetchReviewItems.mockRejectedValue(new Error('network_error'))
    renderPanel()
    await settle()
    // Same rule as the reason above: the operator gets a sentence, never the internal identifier.
    expect(screen.getByText(S.sync.error)).toBeTruthy()
    expect(screen.queryByText('network_error')).toBeNull()
  })

  describe('retry availability', () => {
    it('offers Retry for a reason a later sync can resolve', async () => {
      listing([RETRYABLE])
      renderPanel()
      await settle()
      expect(retryButton()).toBeTruthy()
      expect(dismissButton()).toBeTruthy()
    })

    // Guards the clinical append-only rule: no button may imply it can be waved through.
    it('does NOT offer Retry for a terminal reason', async () => {
      listing([TERMINAL])
      renderPanel()
      await settle()
      expect(retryButton()).toBeNull()
      expect(dismissButton()).toBeTruthy()
    })
  })

  describe('retry outcomes', () => {
    it('reports success and drops the item once the server applied it', async () => {
      listing([RETRYABLE])
      retryReviewItem.mockResolvedValue({ outcome: 'applied', serverTime: '' })
      const { onDismissed } = renderPanel()
      await settle()

      fireEvent.click(retryButton()!)
      await settle()

      expect(retryReviewItem).toHaveBeenCalledWith('c1', { siteId: 's1' })
      // Settled server-side → the local outbox copy must stop tracking it.
      expect(acknowledgeReviewItem).toHaveBeenCalledWith(mockDb, 'c1')
      expect(screen.getByText(/bien été enregistré/)).toBeTruthy()
      expect(screen.queryByText('Modification · Patient')).toBeNull()
      expect(onDismissed).toHaveBeenCalled()
    })

    it('says so plainly when a newer change already superseded it', async () => {
      listing([RETRYABLE])
      retryReviewItem.mockResolvedValue({ outcome: 'skipped', serverTime: '' })
      renderPanel()
      await settle()

      fireEvent.click(retryButton()!)
      await settle()

      expect(screen.getByText(/Sans effet/)).toBeTruthy()
      expect(screen.queryByText('Modification · Patient')).toBeNull()
    })

    // The guarantee this protects: a retry that did not land must keep the item visible.
    it('keeps the item listed when the server still refuses it', async () => {
      listing([RETRYABLE])
      retryReviewItem.mockResolvedValue({
        outcome: 'review',
        reason: 'update_without_base',
        serverTime: '',
      })
      const { onDismissed } = renderPanel()
      await settle()

      fireEvent.click(retryButton()!)
      await settle()

      expect(screen.getByText(/Toujours bloqué/)).toBeTruthy()
      expect(screen.getByText('Modification · Patient')).toBeTruthy()
      expect(acknowledgeReviewItem).not.toHaveBeenCalled()
      expect(onDismissed).not.toHaveBeenCalled()
    })

    it('surfaces a server refusal instead of implying success', async () => {
      listing([RETRYABLE])
      retryReviewItem.mockRejectedValue(new Error('not_retryable'))
      renderPanel()
      await settle()

      fireEvent.click(retryButton()!)
      await settle()

      // A refusal is surfaced rather than silently read as success: the panel shows a sentence,
      // never the server's internal reason code.
      expect(screen.getByText(S.sync.error)).toBeTruthy()
      expect(screen.queryByText('not_retryable')).toBeNull()
      expect(screen.getByText('Modification · Patient')).toBeTruthy()
    })
  })

  it('dismisses an item and settles the local copy', async () => {
    listing([TERMINAL])
    dismissReviewItem.mockResolvedValue({ dismissed: 1, serverTime: '' })
    const { onDismissed } = renderPanel()
    await settle()

    fireEvent.click(dismissButton()!)
    await settle()

    expect(dismissReviewItem).toHaveBeenCalledWith('c1', { siteId: 's1' })
    expect(acknowledgeReviewItem).toHaveBeenCalledWith(mockDb, 'c1')
    expect(onDismissed).toHaveBeenCalled()
  })
})
