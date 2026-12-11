// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { OfflineBanner } from './OfflineBanner'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'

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

const dismissButton = () => screen.queryByRole('button', { name: S.syncStatus.offlineBannerDismiss })

afterEach(cleanup)

describe('OfflineBanner', () => {
  it('says nothing while the browser is online', () => {
    const { container } = render(<OfflineBanner sync={snap({ browserOnline: true })} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows a full-width offline cue when the browser is offline', () => {
    render(<OfflineBanner sync={snap({ browserOnline: false })} />)
    const banner = screen.getByRole('status')
    expect(banner).toHaveTextContent(S.syncStatus.offlineBannerTitle)
    expect(banner).toHaveTextContent(S.syncStatus.offlineBannerBody)
  })

  /**
   * Non-blocking is the whole point: the offline cue must be impossible to miss on a phone
   * WITHOUT stopping the clinician from charting. So it is a polite `status` region, never a modal
   * `dialog`, and it carries no overlay/backdrop element.
   */
  it('is a non-modal status region, not a blocking dialog', () => {
    render(<OfflineBanner sync={snap({ browserOnline: false })} />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('can be dismissed for the current offline episode', () => {
    render(<OfflineBanner sync={snap({ browserOnline: false })} />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    fireEvent.click(dismissButton()!)
    expect(screen.queryByRole('status')).toBeNull()
    expect(dismissButton()).toBeNull()
  })

  /**
   * A dismissal must not silence the banner forever: reconnecting then dropping again is a NEW
   * offline episode and deserves the cue again. If this re-arming broke, a clinician who dismissed
   * once would never be warned about a later outage.
   */
  it('re-arms on the next offline transition after being dismissed', () => {
    const { rerender } = render(<OfflineBanner sync={snap({ browserOnline: false })} />)
    fireEvent.click(dismissButton()!)
    expect(screen.queryByRole('status')).toBeNull()

    // Network returns…
    rerender(<OfflineBanner sync={snap({ browserOnline: true })} />)
    expect(screen.queryByRole('status')).toBeNull()

    // …then drops again: the banner comes back on its own.
    rerender(<OfflineBanner sync={snap({ browserOnline: false })} />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(S.syncStatus.offlineBannerBody)
  })
})
