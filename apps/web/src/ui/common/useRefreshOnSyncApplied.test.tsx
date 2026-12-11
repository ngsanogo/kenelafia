// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { useRefreshOnSyncApplied } from './useRefreshOnSyncApplied'
import { SYNC_APPLIED_EVENT } from '@/sync/syncApplied'

afterEach(cleanup)

/** A minimal host that only subscribes a screen's `reload` to the sync-applied signal. */
function Probe({ onApplied }: { onApplied: () => void }) {
  useRefreshOnSyncApplied(onApplied)
  return null
}

function fireSyncApplied(): void {
  act(() => {
    window.dispatchEvent(new Event(SYNC_APPLIED_EVENT))
  })
}

describe('useRefreshOnSyncApplied (#307)', () => {
  it('calls the callback each time a sync applies, and never on mount', () => {
    const reload = vi.fn()
    render(<Probe onApplied={reload} />)
    expect(reload).not.toHaveBeenCalled() // the screen owns its initial load; the hook only re-runs
    fireSyncApplied()
    fireSyncApplied()
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('always calls the LATEST reload (a screen passes a fresh closure every render)', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(<Probe onApplied={first} />)
    rerender(<Probe onApplied={second} />)
    fireSyncApplied()
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('stops listening after unmount — a screen that is gone never refetches', () => {
    const reload = vi.fn()
    const { unmount } = render(<Probe onApplied={reload} />)
    unmount()
    fireSyncApplied()
    expect(reload).not.toHaveBeenCalled()
  })
})
