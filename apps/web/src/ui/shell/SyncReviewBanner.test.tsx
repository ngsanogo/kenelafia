// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { SyncReviewBanner } from './SyncReviewBanner'

function snap(over: Partial<SyncEngineSnapshot> = {}): SyncEngineSnapshot {
  return {
    browserOnline: true,
    serverReachability: 'up',
    live: true,
    enrolled: true,
    pendingCount: 0,
    reviewCount: 0,
    siteReviewCount: 0,
    phase: 'idle',
    lastSuccessAt: null,
    lastError: null,
    lastAttachmentErrors: 0,
    divergence: null,
    ...over,
  }
}

afterEach(cleanup)

describe('SyncReviewBanner', () => {
  it('stays hidden when both local and server review counts are zero', () => {
    render(<SyncReviewBanner sync={snap()} onOpenReview={vi.fn()} />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows when the server queue has items even if this workstation’s outbox is clean', () => {
    render(<SyncReviewBanner sync={snap({ siteReviewCount: 2 })} onOpenReview={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveTextContent(S.syncStatus.reviewBannerTitle(2))
  })

  it('does not show under server divergence', () => {
    render(
      <SyncReviewBanner
        sync={snap({ siteReviewCount: 1, divergence: 'replaced' })}
        onOpenReview={vi.fn()}
      />,
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('opens sync settings when the operator follows the action', () => {
    const onOpenReview = vi.fn()
    render(<SyncReviewBanner sync={snap({ reviewCount: 1 })} onOpenReview={onOpenReview} />)
    fireEvent.click(screen.getByRole('button', { name: S.syncStatus.reviewBannerAction }))
    expect(onOpenReview).toHaveBeenCalledOnce()
  })
})
